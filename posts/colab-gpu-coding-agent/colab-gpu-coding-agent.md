---
title: i ran my coding agent on a colab gpu, and it compacted itself to death
date: 2026-12-13
description: a local opencode, a rented colab gpu, three dead tunnels and a 17.6k-token baseline hiding inside a 32k context window. the whole build log, measured in the database.
img: /images/colab-gpu-coding-agent/cover.jpg
---

a tweet claimed a 35B model (qwen4-35B-a3b, 3B active) was decoding at up to 195 tok/s on a single rtx 3060 with a custom llama.cpp fork. my question was smaller and more practical: can i keep my coding agent on this laptop — files, shell, tools — and rent the inference from a colab gpu?

yes. the agent stays home; only tokens travel.

```
opencode (this laptop: files, edits, shell, tools)
        │  https + bearer key
        ▼
cloudflare quick tunnel ──► llama-server on a colab VM (the gpu does the math)
```

the provider is a custom openai-compatible entry pointing at the tunnel, with the model alias matching the server's `--alias`. everything else in opencode stays exactly the same. which is how i learned that "the same setup" does not mean "the same context budget".

---

## your plan decides your gpu

my subscription is google ai pro: **200 compute units a month** (they expire after 90 days, rolling), and it unlocks the t4, l4 and a100 — but not the interesting ones. since august 2026 the g4 (rtx pro 6000, 96 gb) and h100 are pro+/ultra only, and ai pro has **no background execution**: close the tab and the runtime is on borrowed time.

| runtime | vram | aliased as | status that night |
|---|---|---|---|
| t4 | 16 gb | free tier | works, slow |
| l4 | 24 gb | paid | allocates instantly |
| a100 | 40 gb | paid | **http 503, every time** |
| a100 high-memory | 80 gb | paid | **http 503, every time** |
| g4 / h100 | 96/80 gb | pro+ only | not even offered |

a100 capacity was simply gone — allocation probes (create, verify, immediately stop) returned 503 in seconds, with and without high-memory, even after accepting colab's terms in the browser. the l4 allocated instantly. the account was fine; the pool was empty. **probe allocation before downloading 76 gb of weights.**

---

## picking a model that fits one gpu

the december 2026 open-weight frontier is enormous and mostly undeployable on one rented card: kimi k3.1 pro is 2.8t parameters (~1.5 tb of mxfp4 weights), glm-5.3 is ~750b, deepseek v4.1 flash ~550b. the models that actually fit in 80–96 gb at usable quantization:

| model | total / active | build that fits | where |
|---|---|---|---|
| glm-5.3-flash | 320b / 18b | ud-iq1_s, 93 gb (+ ram offload) | a100-80 |
| qwen3.8-flash-next | 125b+51b / 6b | ud-iq2_xs, 75.8 gb | a100-80 |
| qwen3-coder-next | 80b / 3b | ud-q6_k_xl, 73 gb | a100-80 |
| inkling-small | 276b / 12b | ud-iq1_s, ~70 gib (1-bit) | a100-80 |
| qwen3-coder-30b | 30b / 3b | q4_k_m, 18.5 gb | l4 (fallback) |

inkling deserves a footnote: the 975b original and 594b "2 small" need 600 gb and ~390 gb respectively — clusters, not cards. the 276b "small" fits my a100 only at 1 bit, where it keeps roughly 71% of its full-precision next-token agreement. a flagship at 1 bit is smaller than it looks and older than it sounds.

---

## the harness broke in every interesting way

the harness is small: a local orchestrator (login with an isolated test account, doctor checks, serve/stop), a server script that runs inside the colab vm (download gguf → build llama.cpp → serve → tunnel), and status polling. isolating the second google account took one trick worth stealing: the colab cli keeps a single oauth token in the os keyring, so i forced a file-backed keyring backend via `PYTHON_KEYRING_BACKEND` plus a separate `--config`. the test account's token lives in one 0600 file in the harness folder; my main login is never touched.

![a technician crouching with a laptop beside a server rack](inline.jpg)

then reality filed its bug reports:

- **port 8080 is taken.** the colab runtime proxy itself lives on 8080 (`8080-gpu-l4-…` in every runtime url), so llama-server died instantly with `couldn't bind http server socket`. fix: probe for a free port starting at 18080.
- **upload needs the folder first.** `colab upload` to `/content/colab-llm/daemon.py` returned http 500 until a prep step created the directory. the contents api does not create parents. fix: mkdir via a short exec before uploading, retry 3x.
- **first exec is slow.** the first cell on a fresh runtime can take minutes to warm up; a 180s timeout on the prep step expired, the exception escaped, and the vm sat orphaned burning ~1 ccu until i stopped it by hand. fix: 600s timeouts, and every timeout path stops the vm before returning.
- **silent builds look dead.** during the ~15-minute llama.cpp compile, the pane showed one frozen line, so i ctrl-c'd a perfectly healthy build at minute 22. fix: stream the build log tail every 15s into the status output, and leave two cores free so status polls don't starve.
- **long exec streams die.** `colab exec` streaming a multi-hour cell eventually loses its websocket (`connection was lost`). fix: the server runs as a **detached daemon** inside the vm; the local side only sends short launch/status execs that can fail and retry without touching the server.
- **no client, no vm.** with the detached design alone, the backend recycled the runtime minutes after my local harness exited (session 404, tunnel 530). fix: a 60s-cadence keepalive poll from the harness while serving; ctrl-c there stops the vm.

each failure was cheap to test for in isolation and expensive to rediscover in production at 3 a.m. the `alloc-test` probe (allocate, verify, stop) exists because of the a100 503s alone.

---

## the compaction loop, measured

the server finally stayed up on the l4 fallback (qwen3-coder-30b, q4). then the subagent tests produced the best data of the night. i pulled them from opencode's sqlite database instead of trusting my impressions:

| session | setup | assistant turns | compactions | uncached input | output |
|---|---|---|---|---|---|
| first subagent (reused 3x) | 32k ctx | 1,444 | **1,447** | 7,022,716 | 535,409 |
| fresh subagent | 32k ctx | 48 | **49** | 60,871 | 22,867 |
| fresh subagent | 64k ctx | 2 | **0** | 17,795 | 179 |
| fresh subagent (readme) | 64k ctx | 2 | **0** | 2,430 | 110 |
| fresh subagent (write code) | 64k ctx | 2 | **0** | 2,525 | 2,376 |

the fresh 32k session is the damning one: 49 compactions in ~11 minutes. read a file → compact → re-read the same file → compact. per-request accounting shows why: the **baseline prompt is ~17.6k tokens** (`cache.read` pinned at 17,589 on every step — system prompt, tool schemas and instruction files). with a 32768 window and an 8192 output reserve, opencode's effective compaction trigger sits at roughly 18k. anything the model actually reads pushes it over; the summary that replaces the history does not retain file contents; the model reads the file again. loop.

session reuse was not the cause — the fresh session reproduced it exactly. the window was.

### the fix was arithmetic

- serve the 30b at **ctx 65536 with q4_0 kv cache**: 17.3 gib of weights + ~1.5 gib of kv fits the l4's 22.5 gib, and the usable budget jumps to ~50k against a 17.6k baseline — about 32k of headroom for tool results;
- dropped every profile's output limit from 16384 to 8192 in the provider config, because output reserve is subtracted from the same window;
- re-ran the exact original failing task (read the readme, answer three questions): first request 17,292 uncached tokens, second request 17,315 cached + 2,349 new, **zero compactions**, correct answer.

all harness profiles now default to ≥65536 context. a context window is not a model spec; it is a budget that your agent's fixed overhead spends before your task gets a token.

---

## trust, but simulate

i asked the colab model to write a bouncing-ball animation with accurate gravity. it produced tidy tkinter code: semi-implicit euler at 240 hz fixed substeps, restitution 0.82, rest detection. instead of applauding, i simulated its physics class headlessly:

- first ground contact at **0.7542s** vs theory √(2·2.8/9.81) = 0.7555s — 0.2% error;
- successive apex heights (above contact) fell by ratios of **0.665–0.671** against e² = 0.6724 — under 1% on the visible bounces;
- settles to rest at exactly one radius above the floor, no jitter, no energy gain.

then i ran the actual gui and it crashed instantly: `winfo_time()` does not exist in this tkinter build. my verification had tested the physics class but never instantiated the app — I verified the layer I claimed, just not the layer that broke. one-line fix (`time.monotonic()`), plus a smoke test that actually opens the window (withdrawn) and pumps frames.

---

## what the meter said

compute units are the honest narrator of this session. ledger of the test account:

| checkpoint | balance |
|---|---|
| start | 200.00 |
| after first l4 attempts (bind failure, rebuilds) | 198.98 |
| after the ~5h serve that died on a lost websocket | 184.57 |
| after the stuck-cleanup run | 182.44 |
| after the orphaned prep-timeout vm | 181.42 |
| after the user-interrupted build | 178.93 |
| after the 46m keepalive run | 176.98 |
| **final, machines off** | **175.17** |

24.83 units for the whole saga. the big line item was not inference — it was **idle and setup time**: every restart re-downloads the weights (18.6 gb even for the small model) and recompiles llama.cpp from scratch, because the vm is ephemeral. a healthy-looking terminal can be a meter running. the final usage read showed 2.73 units/hour while serving, so "just leave it up" costs real money by the hour.

---

## what i'd do again

- **Measure the baseline before sizing the window.** dump one request's token accounting; if your agent harness carries 17.6k of fixed prompt, a 32k model is a demo, not a tool.
- **Output limit is context budget.** reserving 16384 output tokens inside a 32768 window halves your input before compaction even thinks about it.
- **Probe allocation before downloading.** `alloc-test` (create → verify → stop) costs seconds and would have saved three 76 gb download attempts against a 503.
- **Every timeout path stops the vm.** an unhandled exception + a running meter is how 1 ccu becomes a habit.
- **Stream progress or humans will kill healthy builds.** a silent 15-minute compile looks exactly like a hang.
- **Verify at the layer you claim.** physics class ≠ tkinter app; `/models` 200 ≠ tool-calling works; a completed subagent ≠ zero compactions. check the database.
- **Isolate the blast radius.** a second account in a file keyring, a separate session state file, and a stop command you actually run. the test account spent 24.83 units so the main one spent none.

## where it stands now

- harness: local orchestrator + detached in-vm daemon + cloudflare tunnel, one model at a time;
- proven end-to-end (fresh subagents, zero compactions): read a file, answer from it, write and verify a small program;
- a100 shapes still 503 from this account — flash-next at 64k context is one capacity window away;
- test account: **175.17 / 200 units left**, all sessions stopped, nothing left running.

not bad for an evening of yelling at a terminal on the other side of a tunnel.
