---
title: "the scale-to-zero that never happened: mebrifa and the neon free limit"
date: 2026-12-15
description: the mebrifa database was consuming the free plan, almost never sleeping. 81.8 of 100 CU-hours on December 14, thousands of wake-ups per day from workers, health checks and hidden tabs, and fixes that are hard to see in a CPU graph.
img: /images/mebrifa-neon-scale-to-zero/cover.jpg
---

[Mebrifa](https://mebrifa.wired.rs) runs with Bun and Hono on one side and PostgreSQL on Neon on the other. The database is on the free plan, with compute fixed at 0.25 CU. That was enough for current traffic, as long as one specific property of the plan was respected: the compute sleeps after 5 minutes without activity.

On December 14, it had consumed about 81.8 of the month's 100 CU-hours. Approximately 18.2 remained. If it stayed awake all the time, the math was simple: 0.25 CU times 24 hours is 6 CU-hours per day, so 18.2 would last close to 3 days.

It wasn't an isolated spike. It was an entire system waking the database up before it could fall asleep.

## the problem wasn't traffic, it was waking the database

On Neon free, the budget is measured in CU-hours: the compute size multiplied by the time awake, capped at 100 per month. Scale-to-zero is the mechanism that turns that budget into something manageable for a small app. If nothing happens for 5 minutes, the compute suspends and stops consuming. If something happens every 30 seconds, it never suspends.

And there was a lot happening every 30 seconds.

| wake-up source | old cadence | wake-ups per day |
|---|---:|---:|
| email worker | every 30 seconds | 2,880 |
| Prometheus blackbox on the public home | every 30 seconds | 2,880 |
| account deletion and storage worker | every 5 minutes | 288 |
| Christmas cleanup | every hour | 24 |

Added to that were anonymous routes that could touch the database, such as home, OG and challenge, and `/api/me` reading the Christmas configuration with a cache of only 5 seconds. To complete the picture, hidden browser tabs kept requesting data in the background: email in Admin, messages, voting and notification listeners. None of these sources alone looked like a problem. Together, they formed a distributed cron that woke PostgreSQL thousands of times per day.

The first lesson was to change the question. Instead of "which query is heavy?", I started asking "how many times per day does someone wake the compute unnecessarily?".

## workers by event and deadline, not by fixed clock

The first set of fixes touched the background workers. Instead of several independent timers, each queue with its own interval, there is now a shared event-driven worker.

When a queue is idle, it sleeps. It only wakes up when something pokes it, or when a general recovery pass runs, every 6 hours, to pick up any work that was left behind. This changes the nature of the spending: the idle state stops being "check every minute whether there is work" and becomes "wait until there is a reason".

The exceptions are deliberate and deadline-bound:

- **active email stays on a 30-second cadence**, because a queue with a message to send is real, short work. When sending hits a quota, the retry now uses a resume deadline saved in the database (`resumeAt`), instead of hammering every 30 seconds. During a deploy handover, the cadence is kept for 2 minutes, so as not to miss the handover window.
- **account deletion and storage cleanup use the real retry deadlines**, with a floor of 5 minutes. Soon after a new deletion, there is a new quick pass in 5 minutes. If tombstones still remain, the rhythm drops to hourly.
- **the Christmas cleanup schedules by the nearest expiration**: 7 days for an abandoned checkout and 90 days for a report text. If nothing expires for days, there is no reason to wake the database every hour to confirm that.

The right abstraction stopped being the interval and became the deadline. A fixed timer asks "has my interval passed?". A deadline asks "is there any work coming due soon?".

## public route that doesn't wake the database

The second part was taking the database out of the way of those who didn't need it.

The Prometheus monitor stopped probing the public home `/` every 30 seconds and started using `/healthz`, a route that responds without touching the database. A health check that wakes the database to say everything is fine was paying the most expensive cost in the system precisely in order to avoid paying any cost.

The public challenge and OG routes started sharing an in-process 60-second snapshot. HTTP also respects that ceiling, including at the minute rollover, and Admin has local invalidation when something changes. Reels got their own 15-minute snapshot. And, important detail, public challenge and reels now ignore the database session lookup even when the request carries a cookie: they are public routes, and paying for a session query on them was cost without benefit.

The price of that choice is limited and explicit staleness: up to 60 seconds on challenge, up to 15 minutes on reels. Not every cache was lengthened. The Christmas mode key stayed at 5 seconds on purpose, because it is an operational guarantee that needed to take effect quickly. Cache, here, became a per-route decision about how much staleness each screen tolerates.

## a hidden tab is also a client asking

The third part was in the browser, because that is where I found wake-ups that the server could not prevent.

An open and forgotten tab kept polling as if it were in use. The fixes followed the same idea in four places:

- **email in Admin** pauses when the tab becomes hidden and only resumes asking while it is sending something or heading toward `resumeAt`.
- **Messages** keeps 30 seconds while the screen is active and visible. After an idle period, it backs off to 15 minutes. Interaction or the tab returning wakes the cycle immediately, and pagination fills the gaps before marking anything as read, so the backoff doesn't turn into message loss.
- **voting** skips retries with the tab hidden, with backoff and deduplication.
- **notification listeners** started being cleaned up on component unmount, instead of accumulating live subscriptions requesting data forever.

None of this changes what the user sees in normal use. It only changes what a forgotten tab does at 3 in the morning.

## the measured result (and what it doesn't prove)

There were two deploys: the first with the new worker and the public caches, the second with deadline-based scheduling and browser polling. The suite went from 583 to 589 tests between one and the other. There was no migration, no data change, no feature was removed and no paid plan entered the story.

The theoretical effect on idle maintenance is easy to calculate. If the compute stayed awake the whole month at 0.25 CU, that would be 180 CU-hours per month just for existing. If the only wake-ups were the recovery pass every 6 hours, with the compute sleeping about 5 minutes after each one, the cost would fall to approximately 2.5 CU-hours per month. That is a 98.6% reduction in that theoretical idle maintenance component. Important: that number is not measured whole-bill savings, it is the math of the idealized scenario.

The measurement after the second deploy was more modest and, for that very reason, more credible. Neon's metadata went from 82.2833 to 82.6958 CU-hours until the metric update at 08:05 on December 15: an advance of only 0.4125, equivalent to about 1h39 of compute awake at 0.25 CU, or a pace around 0.71 CU-hour per day. 17.30 CU-hours remained and the compute was idle at check time.

Still, it is a signal, not a guarantee. Neon metrics have a delay, and on December 15 there were 17 days left until the January 1 renewal. The observed pace fit comfortably in the rest of the month, but real traffic, an email spike or a deploy at the wrong time can change the math. What can be stated is less and more important: consumption stopped being structural.

## waking a suspended database isn't free

The trade-offs were clear. A suspended compute takes a few hundred milliseconds to wake up, so the first query after an idle period pays that delay. Public snapshots have limited staleness by design. And scheduling by deadline is more complex than a `setInterval`: you need to know what each queue's next due time is, what to keep in the database and what can wait for the recovery pass.

In return, the app's idle behavior started matching the database's idle behavior. Before, each subsystem had its own clock, and all of them rang before the 5 minutes of silence that Neon asks for to sleep.

![A black double-bell alarm clock showing about eight ten](inline.jpg)

## what i take from this

- **Count wake-ups per day before optimizing queries.** A cheap `SELECT` run 2,880 times a day beats any index optimization.
- **Health check doesn't touch the database.** `/healthz` responds without a query. If the check wakes up the resource it watches, it becomes part of the problem.
- **Schedule by deadline, not by interval.** Email sending deserves 30 seconds. An empty queue deserves silence until the next real expiration.
- **Pause what the browser does hidden.** A hidden tab with polling is a client nobody sees consuming budget.
- **A public route doesn't pay for a session.** A short snapshot and an anonymous route without a session lookup take the database out of the path of traffic that doesn't even need identity.

Neon's scale-to-zero works. It only requires the rest of the system to agree to sleep together. In Mebrifa, nobody had turned the feature off. All that was missing was stopping waking the database every 30 seconds to discover there was nothing to do.

## image credits

- cover: [Front of server racks at NERSC](https://commons.wikimedia.org/wiki/File:Front_of_server_racks_at_NERSC.jpg) by Derrick Coetzee (cc0 1.0)
- image: [Clocks 001](https://commons.wikimedia.org/wiki/File:Clocks_001.JPG) by Albertyanks (public domain)
