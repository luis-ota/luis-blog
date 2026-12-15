---
title: why i didn't adopt encore or opentofu (yet)
date: 2026-12-15
description: two good pitches, one hard constraint at R$ 0, and a setup that already works. what encore and opentofu would fix, what they would cost me, and the triggers that would reopen the question.
img: /images/why-i-didnt-adopt-encore-or-opentofu/cover.png
---

Every few months a tool shows up that makes my infrastructure look like a museum piece. This time it was two: **Encore**, which wants me to declare the whole backend in code, and **OpenTofu**, the open source Terraform fork that wants me to declare the whole cloud in code.

Both pitches are good. Both would, in the abstract, make the setup more modern. I read the docs, checked the prices, ran the numbers against what I actually operate, and did nothing. This post is the reasoning, written down so that future me can disagree with it on purpose instead of from memory.

I have one rule for this kind of decision:

> adopt a tool when it removes more work than it adds.

Not "when it is better". Not "when other people use it". When the daily work goes down. A tool that removes a problem I do not have is pure cost, even if the tool is excellent.

![the decision matrix, one row per option](matrix.png)

three options, one constraint. everything above the line is work i would be buying.

## what the infra actually is

Before judging alternatives, the thing being replaced:

| host | shape | resources | runs |
|---|---|---|---|
| core | Ampere A1 (ARM) | 2 OCPU / 12 GB | Coolify 4.7.5, Traefik 3.8.1, shared PostgreSQL 16, the heavy apps |
| sides-a | E2 Micro (AMD) | 1 GB | small apps, managed by the Coolify on core |
| sides-b | E2 Micro (AMD) | 1 GB | small apps, same deal |

Around thirty applications live there, most of them full-stack **Next.js on Bun**. Deploys go: `git push` → GitHub Actions builds the image → pushes to GHCR → calls the Coolify deploy webhook. Cloudflare sits in front with Full (strict), a custom WAF ruleset and TLS 1.2 as the floor. Prometheus, Grafana and blackbox-exporter watch it. Everything is on Oracle's Always Free tier, and the bill is **R$ 0**.

I rebuilt all of this from scratch in one night, which is the best argument against needing infrastructure-as-code right now: the rebuild already happened, by hand, and it worked.

## the flat line at zero

R$ 0 is not a preference. It is the constraint that decides most of these questions before the technical merits get a hearing. A surprise invoice is not an anecdote I can afford to laugh about later.

So every option gets the same two questions:

1. can it bill me?
2. if the answer is "maybe", what does it buy that I do not already have?

Both tools survive question 1 in the abstract — Encore has a free tier, OpenTofu is free software. Both start costing the moment they are actually useful. That gap is where the honest evaluation lives.

## encore: the pitch is genuinely good

Encore's idea: describe the backend as code — Postgres, pub/sub, buckets, cache, cron, secrets, services — and the framework generates the local infrastructure and the cloud infrastructure from that description. `encore run` gives you a working local environment with all the dependencies wired. Deploy goes to Encore Cloud, or to your own AWS or GCP account, with the platform configuring the resources.

For someone starting a new API-heavy product, that is a real reduction in work. Provisioning, local dependency juggling and service scaffolding are exactly the boring parts of a new backend, and Encore removes them.

The numbers, as I read them in December 2026:

| plan | what it includes | price |
|---|---|---|
| Starter | local dev + 2 dev environments on Encore Cloud; fair use of 100k requests/day, 1 GB database, 1 GB object storage, cron at most once per hour, 1 concurrent build; 1M logs/traces, 3M metrics | free |
| Pro | production environments on your own AWS/GCP | **US$ 49 per member/month + US$ 99 per environment/month + US$ 2.50 per resource per environment/month**, cloud bill separate |

Five reasons it did not land here:

1. **It breaks R$ 0.** US$ 49 plus US$ 99 plus a per-resource line, before the AWS or GCP invoice even starts, on a setup whose entire premise is that the invoice does not exist.
2. **There is no Coolify or Oracle target.** The supported paths are Encore Cloud or your own AWS/GCP. My three VMs, the shared Postgres, the Traefik routing, the Cloudflare origin certificates — none of that is a deployment target Encore knows about. Adopting it means replacing the platform, not adding to it.
3. **It duplicates three things I already run.** CI/CD (GHCR, Actions, the Coolify webhook), observability (Prometheus, Grafana, blackbox) and the shared-Postgres policy would all get a second implementation next to the first one. Two sources of truth is not a simplification.
4. **The stack does not match the model.** Encore is built for services behind a gateway: functions, calls between them, infrastructure declared around them. What I run is roughly thirty full-stack Next.js apps that own their routes, their server actions and their rendering. Making them fit means rewriting them. Thirty rewrites to avoid typing some provisioning commands is not a trade, it is a project.
5. **The gain is the part that is already solved.** Provisioning a Postgres or a bucket is not where my hours go. I do it rarely, and when I do it, Coolify has a form for it.

That fifth point is the whole argument in one sentence. Encore solves a real problem. It is just not my problem.

## opentofu: right tool, wrong moment

OpenTofu exists because Terraform stopped being open source. Terraform was released in 2014 under the MPL 2.0; in August 2023 HashiCorp moved it to the Business Source License, and the community forked the last MPL-licensed code. The fork was renamed OpenTofu and handed to the Linux Foundation, where it stays under the MPL 2.0. The manifesto tells the story in the project's own words, and the Linux Foundation announcement covers the governance side:

- [opentofu.org/manifesto](https://opentofu.org/manifesto/)
- [Linux Foundation launches OpenTofu](https://www.linuxfoundation.org/press/announcing-opentofu)

The tool itself is good. A declarative description of the infrastructure, a plan you can read before anything happens, drift detection, and the ability to rebuild an environment from a repository instead of from muscle memory. For a team, that is close to mandatory. For one person rebuilding three VMs that have not changed in months, it is a solution shopping for a problem.

What adopting it would actually add to my plate:

- **a state backend.** Terraform and OpenTofu keep state, and the state contains everything: IPs, resource IDs, sometimes credentials. That means a bucket or a database to hold it, locking so two applies cannot collide, versioning, and a backup story. Another piece of infrastructure to keep alive, to protect the infrastructure.
- **provider credentials.** An Oracle Cloud API key, tenancy and compartment identifiers, plus whatever Cloudflare provider I wire in later. Another secret set with real destructive power, stored somewhere, rotated eventually.
- **an import of everything that already exists.** The three instances, the block volumes, the VCN, the subnet, the security lists, the reserved public IPs. Import is doable and tedious, and every resource is a chance to get the mapping wrong in a way that only shows up in the next plan.
- **drift to chase.** Coolify changes things. So does Cloudflare, and so do I at 1am. Once a declaration exists, every manual change becomes drift, and drift becomes a chore with a guilt attached.
- **the `apply` that eats the free tier.** This is the one that decides it. My capacity is not fungible. The A1 shape was hard to get — "out of host capacity" is a real error I have hit — and Always Free resources come with shape limits, block volume quotas and reserved IPs that are easy to lose and annoying to get back. A plan that decides to replace an instance because an attribute changed is exactly the failure mode I cannot afford at R$ 0. The blast radius of a wrong `apply` here is not "recreate it in a minute", it is "the free capacity is gone and the apps are down while I wait for a slot".

There is also a quieter cost: OpenTofu describes the cloud, and Coolify already describes the containers, domains, TLS and deploys. Two layers claiming ownership of the same host is how you get a proxy config fighting a hand-written YAML file, which I have already lived through once.

## when the answer changes

"Not now" is a decision with an expiry condition, not a rejection. I would reopen both files if any of these became true:

- **more than one cloud or provider.** Right now it is Oracle plus Cloudflare. The moment a second compute provider matters, hand-managed provisioning stops scaling and OpenTofu starts earning its state file.
- **preview environments per pull request.** Ephemeral environments are the one case where declarative infrastructure clearly pays: create, test, destroy, repeat. I do not have them, and I do not need them for a blog and a handful of small apps.
- **a second operator.** Infrastructure that lives in one person's head is fine for one person. The day someone else has to deploy, the declarations become documentation that cannot lie.
- **an audit or compliance requirement.** Nothing I run needs to prove who changed what, when. If that changes, the conversation changes with it.
- **a real need to rebuild from zero, repeatably.** Not "it would be nice". An actual recurring need, like several environments or a disaster recovery target.

For Encore specifically, the trigger is different: a new product that is API-first, service-shaped and greenfield, where I would be writing the services from scratch anyway. Then "declare the backend and get local infrastructure for free" is a genuine head start, and the Pro pricing can be compared against the hours it saves. Not for retrofitting thirty existing apps.

## the boring part is the point

The infra I have is boring on purpose. Three VMs, one manager, one proxy, one database server, one pipeline, one dashboard. It fits in my head, which matters more than it sounds, because the bottleneck was never provisioning. It is attention. Every additional control plane, state file and credential set is a thing that can page me, and none of them make the products better.

Modern is not a goal. Fewer moving parts is a goal. So is a bill that stays at zero while I sleep.

I will revisit this in six months, or the first time a `git push` deploy breaks in a way Coolify cannot explain. Until then, the boring stack stays, and the tabs stay open.

## links

- [opentofu.org](https://opentofu.org/) — the fork, MPL-2.0, Linux Foundation
- [opentofu.org/manifesto](https://opentofu.org/manifesto/) — why the fork exists
- [encore.dev](https://encore.dev/) — the framework and its pricing
