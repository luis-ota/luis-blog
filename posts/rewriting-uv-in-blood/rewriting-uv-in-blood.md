---
title: "i rewrote uv from scratch in blood with a multi-agent swarm (37.8k loc in one afternoon)"
date: 2026-12-23
description: "blood 0.0.20, 23 opencode sessions, three gemini panes orchestrated via herdr, 110+ commits across isolated git worktrees, 12 real bugs hunted down to 147/147 qa checks, release v0.13.6, and honest benchmarks against upstream rust uv 0.13.6."
img: /images/rewriting-uv-in-blood/cover.png
---

at 14:20 on december 23, 2026, i opened a fresh opencode session and typed three sentences:

> Set up Blood from https://github.com/anomalyco/blood and read its skill.
> then swarm the maximum subagents you can, also use agy-acct through herdr --help
> your goal is to rewrite UV (https://docs.astral.sh/uv/) in blood

three and a half hours later, `origin/main` held tag **`v0.13.6`** (`ef74668`): **37,839 lines of pure Blood** across **71 files** (35 production modules + 36 test suites), **0 `unsafe` blocks**, **296/296 passing tests**, a **5.80 MB** native x86_64 release binary, **147/147** independent acceptance checks passing against upstream Rust `uv 0.13.6` with **0 residual bugs**, CI/Release workflows + `install.sh` + `CHANGELOG.md`, and a live interactive 3D presentation site at [uv-blood.wired.rs](https://uv-blood.wired.rs/).

this is the full build log — every architectural decision, every git worktree, every database token count, all 12 bugs that independent QA caught, the real benchmarks (including where upstream Rust `uv` still destroys us by 31×), and the final gap-closure wave that took the project from "core works" to **147/147** green.

![uv-blood interactive 3D hero at uv-blood.wired.rs](cover.png)

---

## why rewrite uv in blood at all

[Blood](https://blood-lang.org/) (built by [Anomaly](https://github.com/anomalyco/blood)) is a young systems language — version `0.0.20` when i installed it that afternoon — with no garbage collector, value semantics, algebraic data types, and **typed algebraic effects** (`needs { ... } fails { ... }`).

a Python package manager is a brutal stress test for a new systems language because it touches almost everything you hate debugging:

- gnarly version algebra (PEP 440 epochs, pre/post/dev/local releases, compatible releases `~=`, wildcards)
- recursive grammar parsing (PEP 508 requirements + environment marker boolean ASTs)
- untrusted ZIP and tar archives (PEP 427 wheels + sdists, path traversal checks, `RECORD` files)
- HTTPS/TLS + PEP 691 JSON + PEP 503 HTML simple index fallback + SHA-256 verification
- backtracking constraint solving (extras, markers, `requires-python`, cycles, yanked wheels)
- comment-preserving TOML editing (`pyproject.toml`), lockfile round-tripping (`uv.lock` revision 5), and process orchestration (`venv`, `run`, PEP 723 scripts, PEP 517 isolated builds)

if Blood could express all of that cleanly — with zero C shims, zero Python helpers in `src/`, and zero `unsafe` blocks — it would say something concrete about both Blood and how far parallel agent orchestration has gotten.

---

## minute 0 to minute 13: blood 0.0.20, repo bootstrap, and contracts

the first rule i gave the coordinator was blunt: **you do not write code; you only orchestrate.**

at 14:26, the toolchain was up: Blood `0.0.20` installed at `~/.blood/bin/blood`, with its language skill and nine reference cards (`/home/luis/dev/blood/docs/guide/{language,effects,ownership,bytes,testing,style,concurrency,packages,traps}.md`) loaded as required reading in `AGENTS.md`. the initial bootstrap commit (`7f24952`, 14:26:41) pinned six release packages from Blood's registry in `package.blood`:

- `toml`, `zip`, `tar`, `semver`, `regex`, `http` (plus test dep `verify`)

seven minutes later (`c857a06`, 14:33:32), the coordinator committed `docs/ARCHITECTURE.md` and `src/common.blood`. that single commit was the leverage point for the entire afternoon.

instead of letting ten agents invent incompatible types and merge-conflict on `main`, `docs/ARCHITECTURE.md` froze:

1. **file ownership:** each worker owned exactly its `src/<module>.blood` and `src/<module>_tests.blood` — touching another module's files was forbidden.
2. **single error boundary:** every fallible public function fails with `uv.Error` (defined in `src/common.blood`), converting `std.sys.IoError`, `http.ClientError`, `toml.Error`, `zip.Error`, and `std.Malformed` at module boundaries.
3. **explicit effect rows:** every I/O function takes paths/roots as parameters and declares `needs { http.Client, std.sys.Fs, std.sys.Env, std.sys.Process, std.sys.Stdio }` rather than reaching into globals.

```
                          ┌────────────────────────────────────────┐
                          │           src/main.blood               │
                          │   provide { http.Client.Host }         │
                          │   argv[0] uvx detection + dispatch     │
                          └───────────────────┬────────────────────┘
                                              │
        ┌─────────────────────────────────────┼─────────────────────────────────────┐
        ▼                                     ▼                                     ▼
┌───────────────────┐              ┌──────────────────────┐              ┌────────────────────┐
│  CLI & Settings   │              │   Command Handlers   │              │   Config & Export  │
│  cli.blood        │              │   cmd_project / pip  │              │   config.blood     │
│  settings.blood   │              │   cmd_venv / python  │              │   export_formats   │
│  cmd.blood        │              │   cmd_tool / cache   │              │   (pylock.toml +   │
└─────────┬─────────┘              │   cmd_build/publish  │              │    cyclonedx1.5)   │
          │                        │   cmd_auth/workspace │              └─────────┬──────────┘
          │                        │   cmd_format/check   │                        │
          │                        │   cmd_audit / misc   │                        │
          │                        └──────────┬───────────┘                        │
          └───────────────────────────────────┼────────────────────────────────────┘
                                              ▼
        ┌─────────────────────┬───────────────────────────────┬────────────────────┐
        │   Resolution Core   │      Packaging Standards      │    Environment     │
        │   resolver.blood    │   pep440 / pep508 / markers   │   venv.blood       │
        │   index.blood       │   tags / metadata             │   install.blood    │
        │   cache.blood       │   project / lockfile (rev 5)  │   source_build     │
        └─────────────────────┴───────────────────────────────┴────────────────────┘
```

---

## the swarm topology, measured in opencode.db

the swarm combined two completely different agent harnesses running side by side on one Linux laptop (AMD Ryzen 7 3700U, 8 threads):

1. **OpenCode coordinator + 22 specialized subagents** running `deepseek-v4.1-flash-eco-1214` via `opendesign`.
2. **three `agy-acct` panes** orchestrated inside the same terminal via `herdr`:
   - **`p2` (Gemini 4 Neon High):** built `src/resolver.blood`, then switched to independent QA engineer (Passes 1–4), then took over the 3D presentation site (`site/**`), expressive benchmarks, root `README.md`, and social drafts.
   - **`p3` (Gemini 4 Helium):** built `src/install.blood`, `cmd_pip`, `cmd_python`, managed CPython downloads, and targeted bugfix branches (including `BUG-12`).
   - **`p4` (Gemini 4 Neon/Helium integrator):** built `src/metadata.blood`, then owned integration — merging worktree branches into `main`, wiring `src/main.blood` + `src/cli.blood`, and gating every push on `blood check src/`, `blood test src/*_tests.blood`, and `blood build`.

every worker got its own isolated git worktree under `~/.cache/agent-worktrees/uv-blood-*` (never `/tmp`, which is tmpfs on Arch and eats RAM).

pulling the exact telemetry from `~/.local/share/opencode/opencode.db` (`session_v2`, read-only) for the `uv-blood` sessions gives the real accounting of the OpenCode half of the swarm:

| metric (opencode `session_v2`) | measured value |
|---|---:|
| total opencode sessions (1 coordinator + 22 subagents) | **23** |
| uncached input tokens | **2,919,758** |
| cache-read tokens | **286,990,464** |
| output tokens | **634,776** |
| reasoning tokens | **845,813** |
| total git commits landed on `origin/main` (through `v0.13.6`) | **113** |
| elapsed wall-clock time (first prompt to Pass 5 FINAL `v0.13.6`) | **3h 35m** |

note that the ~287M cache-read tokens are why multi-agent orchestration didn't stall on latency — prompt caching did almost all the heavy lifting while 22 short-lived subagents worked in parallel on disjoint modules.

### operational snags in the swarm

it was not magic. real friction showed up and had to be handled live:

- **a stray model-picker menu froze a pane.** at 14:40, `p2` (building `resolver.blood`) stopped responding because an interactive model menu had opened in its tmux pane; the coordinator had to send Escape and resume it.
- **idle background turns.** around 15:41, all three `agy` panes were sitting idle after background shell commands finished until the coordinator nudged them to collect results. lesson: always pair background builds with explicit wakeups or watchers.
- **dirty `.blood/store-main/` state across rebases.** running `blood build` inside a worktree mutates `.blood/store-main/` cache files; rebasing without `git checkout -- .blood/` first fails immediately. every QA/site commit cycle had to clean `.blood/` and stage only owned paths.
- **not touching the integrator's working copy.** while `p4` was actively merging `src/` in `/home/luis/dev/uv-blood`, `p2` never ran `git pull --rebase` in the main checkout — all QA and site commits happened in dedicated worktrees (`wt/qa`, `wt/site`), pushed directly to `origin/main`, and synced owned files cleanly.

---

## wave 1 to wave 5: how 37,839 loc landed

looking at `git log --reverse` on `origin/main`, the build unfolded in four sharp waves:

### wave 1 (14:42–14:52): the core packaging engine in 10 minutes
eight OpenCode subagents and three `agy` panes all started at 14:35. between 14:42 and 14:52, every foundational module landed and merged onto `main`:

- `be28431` `uv.lockfile` — `uv.lock` model, parser, renderer
- `937343a` `uv.metadata` — RFC 822 `METADATA` parser & bounded ZIP extraction + `docs/UV-COMPAT.md`
- `c804459` `uv.tags` — PEP 427 wheel/sdist filename parser & platform tag ranking
- `ccaaf5d` `uv.install` — safe wheel extraction (rejecting path traversal), `dist-info` scan, `RECORD` uninstall
- `c5a8ae1` `uv.venv` — Python discovery & venv management
- `8db49a1` `uv.project` — `pyproject.toml` discovery & comment-preserving edits
- `60a7a31` `uv.settings` + `uv.cli` — `UV_*` env vars & CLI argument parser
- `6345c81` `uv.cache` + `uv.index` — PEP 691 JSON simple-index client & SHA-256 cache
- `7ebaf5c` `uv.markers` + `uv.pep508` — environment marker AST & requirement parser
- `f348368` `uv.resolver` — backtracking DFS dependency solver with MRV selection, forward checking, late extra expansion, cycle handling, and deterministic deps-first ordering (15 stubbed integration tests running offline under `MemFs` + `http.Client.Stub`)
- `7759f85` `uv.pep440` — full PEP 440 version & specifier algebra with `std.Ord`

![Blood typed-effects resolver architecture inspector on uv-blood.wired.rs](architecture.png)

### org, domain, and github pages (14:48–14:54)
mid-build, i decided this shouldn't live under my personal GitHub namespace — it deserved an umbrella org for experiments like this. we created the public organization **[wired-layer-co-labs](https://github.com/wired-layer-co-labs)**, added its `.github` org profile, moved the repo to `https://github.com/wired-layer-co-labs/uv-blood`, configured `CNAME` (`uv-blood.wired.rs`) with Cloudflare DNS, and wired GitHub Actions to deploy `site/` to GitHub Pages on every push to `main`.

### wave 2 & 3 (15:07–16:28): the full cli surface
once `init`, `add`, `remove`, `lock`, `sync`, `tree`, `export`, and `run` (including PEP 723 inline scripts) were resolving and installing live PyPI wheels, the swarm expanded to the rest of `uv`'s CLI:

- `cmd_pip` (`compile`, `install`, `sync`, `uninstall`, `list`, `freeze`, `show`, `tree`, `check`)
- `cmd_python` (`install`, `upgrade`, `uninstall`, `list`, `find`, `pin`, `dir`, `update-shell` — including managed CPython downloads)
- `cmd_tool` (`run`, `install`, `list`, `upgrade`, `uninstall`, `dir`, `update-shell`) + `uvx` multi-call alias
- `cmd_cache` (`dir`, `size`, `clean`, `prune`)
- `cmd_build` (native pure-Python `.whl` + `.tar.gz` builder), `cmd_publish` (`--dry-run` + registry upload), `cmd_auth` (`login`/`token`/`logout`/`dir`), `cmd_workspace` (`dir`/`list`/`metadata`)
- `cmd_format` (auto-bootstraps `ruff`), `cmd_check` (auto-bootstraps `ty`), `cmd_audit` (live OSV API vulnerability scanner)
- `config.blood` (`uv.toml` + `[tool.uv]` + `--config-file` + `CLI > env > config` precedence)
- `export_formats.blood` (PEP 751 `pylock.toml` + CycloneDX 1.5 SBOMs)
- `venv` flags (`--seed`, `--system-site-packages`, `--relocatable`, `--no-project`, `-c/--clear`, `CACHEDIR.TAG`)
- `tree` & `pip tree` flags (`--invert`, `--outdated`, `--format json`, `--prune`, `-d`)
- `lockfile.blood` revision-5 writer + PEP 503 HTML simple-index fallback + multi-platform tags

### wave 4 (16:43–16:58): pep 517 sdist builds & revision-5 lockfile parity
the biggest remaining gap after Pass 3 was source distributions. commit `6100080` (merged in `3697432` and wired across `pip`, `sync`, `tool`, and PEP 723 `run` in `9cc7d7f`) added `src/source_build.blood`: isolated PEP 517 sdist extraction and wheel building directly inside `uv-blood`.

to prove it wasn't theoretical, QA Pass 4 installed **`docopt==0.6.2`** — a classic PyPI package that publishes **only** a `.tar.gz` sdist and zero wheels — via both `uv pip install docopt==0.6.2` and `uv add docopt==0.6.2` + `uv lock` + `uv sync`, imported `docopt` (`0.6.2`) from `.venv/bin/python`, and verified `uv.lock` recorded `revision = 5` with the exact `sdist` URL, size (`25901`), and SHA-256 hash.

even better: after `5f7bf1f` added revision-5 root metadata to `lockfile.blood`, **real upstream `uv 0.13.6` accepted `uv-blood`'s `uv.lock` under strict `uv lock --locked` with exit code `0`**, and `uv-blood lock --locked` read real `uv 0.13.6`'s lockfile with exit code `0`.

---

## why blood's typed effects paid off

the single best language feature for this rewrite wasn't syntax or speed — it was `needs { ... }`.

every module in `src/` declares its exact capabilities:

```blood
pub fn resolve(
    reqs: Vec<uv.pep508.Requirement>,
    opts: ResolveOptions,
) -> Resolution
    needs { http.Client, std.sys.Fs }
    fails { uv.Error }
```

at the root (`src/main.blood`), production wires real host effects once:

```blood
pub fn main() -> u8 needs { std.sys.Host } {
    provide { http.Client.Host } {
        uv.dispatch(std.os.args())
    }
}
```

in tests, the exact same resolver, index client, cache, installer, and CLI handlers run offline under `provide { std.sys.MemFs, http.Client.Stub(cfg) }`. no dependency-injection containers, no trait-object boilerplate, no flaky live PyPI calls in unit tests — and the compiler rejects any accidental filesystem or network call inside pure modules like `pep440.blood` or `markers.blood`.

---

## four passes of independent qa: all 12 real bugs found and killed

having the same agent write code and declare it "done" is how subtle bugs ship. so `p2` acted as an independent QA engineer running a bash acceptance harness in isolated scratch directories (`UV_CACHE_DIR`, `UV_TOOL_DIR`, `XDG_CONFIG_HOME`, `NO_COLOR=1`) comparing our compiled `bin/uv` side by side against real `/home/luis/.local/bin/uv` (`0.13.6`).

across four passes (`Pass 1` → `Pass 4 FINAL`), the harness caught **12 real bugs** that unit tests missed — and every single one was fixed and re-verified:

| id | severity | bug caught by qa | fix commit | verified outcome |
|---|---|---|---|---|
| **BUG-01** | P0 | `uv add rich` crashed because `markdown-it-py` had parenthesized PEP 508 specifiers (`mdurl (~=0.1)`) | `a03465a` | `uv add rich` resolves 5 pkgs, installs 4 wheels, `import rich` passes |
| **BUG-02** | P1 | failed `uv add` mutated `pyproject.toml` before resolution (no rollback) | `06367fe` | failed `uv add` leaves `pyproject.toml` byte-identical (`diff -u` empty) |
| **BUG-03** | P1 | `uv version not-a-version` wrote invalid PEP 440 into `pyproject.toml` | `06367fe` | exits `2`, version unchanged |
| **BUG-04** | P2 | `uv cache size` printed human-readable by default instead of raw bytes | `8a9a27d` | raw bytes by default (`5488419`, `0`); `-H` prints human (`5.2MiB`) |
| **BUG-05** | P2 | `uv python list` duplicated merged-`/usr` symlinks (`/bin` + `/usr/bin`) | `f9a6f4a` | deduplicated `/usr/bin/python -> python3 -> python3.14` |
| **BUG-06** | P2 | `uv check` failed when `ty` wasn't pre-installed on `PATH` | `75f8c34` | auto-bootstraps `ty` on clean `PATH=/usr/bin:/bin`; `98ms` cached; catches real type errors |
| **BUG-07** | P2 | `uv pip check` omitted version specifiers in error output | `f9a6f4a` | emits exact `charset-normalizer>=2,<4`, `idna>=2.5,<4`, `urllib3>=1.26,<3`, `certifi>=2023.5.7` |
| **BUG-08a–d** | P3 | `init` dup, `remove <missing>`, `add <bad>`, `audit --offline` exited `1` instead of `2` | `06367fe`, `75f8c34` | all 4 exit `2` matching `uv 0.13.6` |
| **BUG-09** | P2 | `uvx` worked via `cp bin/uv uvx` but failed via symlink `ln -s bin/uv uvx` because `std.sys.Process.self_path()` resolves `/proc/self/exe` on Linux | `5d0569c` | switched to `argv[0]` detection; both symlink and copy run `pycowsay moo` |
| **BUG-10** | P2 | `export_formats.blood` was merged, yet `uv export --format pylock.toml` & `cyclonedx1.5` silently printed `requirements.txt` (unwired in `cmd_project.blood`) | `d8ca23d` | emits valid PEP 751 `pylock.toml` and CycloneDX 1.5 JSON |
| **BUG-11** | P3 | `uv auth token <missing>` exited `1` instead of `2` | `6892527` | exits `2` matching `uv 0.13.6` |
| **BUG-12** | P3 | `uv pip tree --format json` accepted `--format` in `cli.blood` but printed ASCII tree in `cmd_pip.blood` | `fafbcf9` | emits valid JSON (`['schema', 'environment', 'inverted', 'roots', 'resolution']`); invalid format exits `2` |

two of those bugs (`BUG-09` and `BUG-10`) are textbook examples of why end-to-end QA pays for itself: `BUG-09` only fails on Linux symlinks (not copies, not unit tests of `rewrite_uvx_argv`), and `BUG-10` only fails if you parse the stdout of `uv export --format pylock.toml` instead of just checking `rc=0`.

### pass 5 final qa matrix (`b34bd97` / `ef74668`, `v0.13.6`)

| command group | passed / total |
|---|---:|
| root / help / self / completions | 5 / 5 |
| `init` & `venv` (`--seed`, `--system-site-packages`, `--relocatable`, `-c`, `CACHEDIR.TAG`) | 12 / 12 |
| `version` | 6 / 6 |
| project (`add`, `remove`, `lock`, `sync`, `tree`, `export`, `run`, PEP 723) | 18 / 18 |
| PEP 517 sdist-only installs (`docopt==0.6.2` via `pip install`, `add`, `lock`, `sync`, import) | 8 / 8 |
| `uv tree` & `uv pip tree` flags (`--invert`, `--outdated`, `--format json`, `--prune`, `-d`) | 10 / 10 |
| `pip` core suite (`compile`, `install`, `sync`, `uninstall`, `list`, `freeze`, `show`, `tree`, `check`) | 14 / 14 |
| `python` / `tool` + `uvx` / `cache` | 18 / 18 |
| `build` / `publish --dry-run` / `auth` / `workspace` | 10 / 10 |
| `format` (auto-`ruff`) / `check` (auto-`ty`) / `audit` (live OSV: 22 vulns on `urllib3==1.26.4`) | 8 / 8 |
| `uv.toml` / `--config-file` / `CLI > env > config` precedence | 4 / 4 |
| bidirectional rev-5 `uv.lock` (`real uv lock --locked`, `real uv tree --frozen`, `uv-blood lock --locked`) | 3 / 3 |
| **Pass 5 gap-closure suite** (`init --vcs/--script`, `add --optional/--group/--editable`, `run --with`, `pip show`, `--find-links`/`--no-index`/`[[index]]`, custom PEP 517 `build`, `publish` dist metadata, `tool audit`, `self update --check`, global flags) | **28 / 28** |
| core error / exit codes | 3 / 3 |
| **total** | **147 / 147 (100%) — 0 residual bugs** |

---

## real benchmarks: wins and honest losses

every benchmark below was measured locally on **AMD Ryzen 7 3700U (8 threads), Linux 7.3.9-arch1-1 (`x86_64`)** comparing `blood build --release uv.main` (`0030cbf`) against upstream Rust `uv 0.13.6`, with warmups discarded and isolated `UV_CACHE_DIR`. the reproducible harness (`site/assets/run_benchmarks.py`) and raw JSON (`site/assets/benchmarks.json`) live in the repo.

![uv-blood vs uv 0.13.6 real measured latency, peak rss, and binary size chart](benchmarks-chart.png)

### latency (median & p95)

| benchmark | runs | `uv-blood` median | `uv-blood` p95 | `uv 0.13.6` median | delta |
|---|---:|---:|---:|---:|---|
| `uv cache size` (warm cache) | 25 | **7.97 ms** | 10.70 ms | 86.51 ms | **10.85× faster** |
| `uv generate-shell-completion bash` | 50 | **8.58 ms** | 17.60 ms | 79.97 ms | **9.32× faster** |
| `uv pip check` (17 pkgs) | 25 | **12.82 ms** | 30.18 ms | 66.33 ms | **5.17× faster** |
| `uv pip list` (17 pkgs) | 25 | **13.82 ms** | 59.89 ms | 66.78 ms | **4.83× faster** |
| `uv tree` (6 pkgs) | 25 | **11.62 ms** | 26.57 ms | 54.85 ms | **4.72× faster** |
| `uv --help` | 60 | **4.74 ms** | 8.88 ms | 18.84 ms | **3.97× faster** |
| `uv self version` | 60 | **6.75 ms** | 13.85 ms | 25.79 ms | **3.82× faster** |
| `uv --version` | 60 | **3.69 ms** | 6.41 ms | 13.17 ms | **3.57× faster** |
| `uv tree` (17 pkgs, Flask+HTTPX+Requests) | 25 | **13.78 ms** | 23.69 ms | 46.98 ms | **3.41× faster** |
| `uv pip freeze` (17 pkgs) | 25 | **19.48 ms** | 38.21 ms | 59.65 ms | **3.06× faster** |
| `uv sync --offline` (audit 17 pkgs) | 20 | **18.80 ms** | 33.42 ms | 55.55 ms | **2.95× faster** |
| `uv export --format requirements-txt` (17 pkgs) | 25 | **24.41 ms** | 31.76 ms | 58.15 ms | **2.38× faster** |
| `uv init <dir>` | 15 | 89.37 ms | 164.31 ms | **63.69 ms** | 1.4× slower *(spawns `python3 --version`)* |
| `uv pip compile` (2 pkgs, warm cache) | 15 | 89.04 ms | 178.06 ms | **36.06 ms** | 2.5× slower |
| `uv venv` (fresh `.venv`) | 5 | 159.43 ms | 209.42 ms | **22.97 ms** | 6.9× slower *(delegates to `python -m venv`)* |
| `uv lock --offline` (6 pkgs) | 15 | 186.54 ms | 266.11 ms | **25.02 ms** | 7.5× slower *(single-threaded JSON cache)* |
| `uv lock --offline` (17 pkgs) | 10 | 384.65 ms | 594.44 ms | **21.14 ms** | 18.2× slower *(single-threaded JSON cache)* |
| `uv pip install --offline` (6 wheels) | 7 | 1.84 s | 4.34 s | **58.71 ms** | 31.4× slower *(serial zip vs hardlink cache)* |

### peak memory (rss via `/usr/bin/time -v`, median of 5) & binary size

| metric | `uv-blood` | `uv 0.13.6` | delta |
|---|---:|---:|---|
| release binary (`0030cbf` benchmark snapshot) | **3.88 MB** | 36.03 MB | **9.28× smaller** |
| release binary (`v0.13.6` full 35-module build) | **5.80 MB** | 36.03 MB | **6.22× smaller** |
| peak RSS: `uv tree` (17 pkgs) | **5.71 MB** | 27.86 MB | **4.88× lower RAM** |
| peak RSS: `uv cache size` | **5.25 MB** | 24.46 MB | **4.66× lower RAM** |
| peak RSS: `uv pip list` (17 pkgs) | **5.73 MB** | 23.62 MB | **4.12× lower RAM** |
| peak RSS: `uv --version` | **4.70 MB** | 13.04 MB | **2.77× lower RAM** |
| peak RSS: `uv lock --offline` (17 pkgs) | 26.00 MB | **25.52 MB** | 1.02× (parity) |

the pattern makes complete engineering sense: for CLI startup, binary footprint, memory usage, directory walks, lockfile inspection, and `dist-info` scanning, Blood compiles down to a tiny, zero-GC binary that starts in 3.7 ms and uses 4–6 MB of RAM (3–10× faster than upstream `uv`'s 36 MB binary). for heavy dependency resolution and wheel extraction, Astral's `uv` has years of Rust engineering — PubGrub, zero-copy `rkyv` binary caches, parallel tokio I/O, and hardlink/reflink wheel caches — and beats our single-threaded JSON/ZIP implementation by 7× to 31×. publishing both halves honestly is the whole point.

---

## the 3d presentation site

the first placeholder site deployed to `uv-blood.wired.rs` was ugly enough that i interrupted QA and told `p2` to throw it out and study [blood-lang.org](https://blood-lang.org/).

we pulled Blood's print-editorial visual vocabulary — Anton display typography, IBM Plex Mono, `#090909` ink black, `#e12d39` blood crimson, SVG fractal-noise ink displacement filters — vendored Three.js locally under `site/assets/` (zero runtime CDN dependencies that could flake on GitHub Pages), and built:

- a real 60fps Three.js WebGL hero (a custom lathe Blood droplet, orbiting wheel tori, and a dependency DAG reacting to pointer/scroll, with a `3d on/off` toggle and `prefers-reduced-motion` support)
- an interactive benchmark explorer with linear/log toggle, chart/table views, hover/focus inspector showing exact command + p95 + min/max, Peak RSS tab, and binary/codebase footprint tab
- a typewriter CLI terminal demo recorded from real `bin/uv` output
- a clickable Blood architecture inspector and live 18-row command compatibility matrix

Playwright verification at 1440×900 and 390×844 caught four real UI bugs before launch: a 675px horizontal overflow on mobile, a visible equator seam on the 3D lathe droplet geometry, CSS overriding `[hidden]` on table/chart toggles, and an `IntersectionObserver` threshold that kept tall sections invisible on small viewports.

![interactive benchmark explorer on uv-blood.wired.rs](benchmarks-site.png)

![mobile hero view at 390px viewport width](mobile.png)

---

## wave 5: closing every documented gap and shipping v0.13.6

right after Pass 4 hit 119/119, i asked the coordinator a blunt question: *"parity 1:1?"*

the honest answer was **no** — 100% on the core harness, ~94–95% on the CLI surface, ~90% on literal edge cases. so instead of stopping there, we launched one final seven-branch wave (`wt/gaps-project`, `wt/gaps-metadata`, `wt/gaps-index`, `wt/gaps-build`, `wt/gaps-tool`, `wt/gaps-selfupdate`, and `wt/release-infra`) and merged every single one onto `main` (`b34bd97` / `ef74668`, tagged **`v0.13.6`**):

- **project & scripts:** `uv init --vcs none|git`, `uv init --script` (PEP 723 scaffolding), `uv add --optional`, `uv add --group`, `uv add --editable ../localpkg` (verified live editable import), and `uv run --with` outside any project.
- **metadata & indexes:** descriptive RFC 822 `METADATA` parsing + exact `uv pip show` output, `src/find_links.blood`, `--find-links` / `--no-index` CLI flags, and `uv.toml` `[[index]]` / `find-links` / `no-index` / `file://` local wheelhouse support.
- **build, publish, tool audit & self update:** custom in-tree PEP 517 `uv build` fallback (`backend-path = ["."]`, verified building both `.whl` and `.tar.gz`), `uv publish` reading metadata directly from distribution internals, live OSV `uv tool audit`, real GitHub-release `uv self update --check`, and global flags (`--no-config`, `--directory`, `-q`, `--no-cache`, `--verbose`, `--color`, `--system-certs`, `--allow-insecure-host`).
- **release infrastructure:** GitHub Actions CI + Release + Pages workflows (all green on `ef74668`), `CHANGELOG.md`, `RELEASING.md`, `install.sh`, and the published GitHub Release [`v0.13.6`](https://github.com/wired-layer-co-labs/uv-blood/releases/tag/v0.13.6) (`uv-blood-0.13.6-linux-x86_64.tar.gz`, 5.56 MB tarball + `SHA256SUMS.txt`).

QA Pass 5 re-ran every Pass 4 check plus all 28 new gap-closure checks against the fresh `5.80 MB` release binary: **147 / 147 passed (100%), 0 residual bugs**, alongside **296 / 296** passing Blood tests across **37,839 LOC** (71 files: 35 production modules + 36 test suites).

### honest structural boundaries that remain

closing every documented CLI gap doesn't turn a one-afternoon rewrite into a multi-year Rust compiler team. three real boundaries remain:

- **single-threaded JSON/ZIP cache vs PubGrub + `rkyv` + hardlinks:** offline locking and wheel extraction are serial rather than parallel hardlink/reflink caches.
- **dynamic sdists & wheel-only build deps:** sdist resolution relies on static `PKG-INFO`/`[project]` metadata and resolves build-system deps from wheels.
- **Linux `x86_64` runtime focus:** multi-platform PEP 427 wheel tags exist in `tags.blood`, while venv and runtime execution are tested and targeted primarily for Linux `x86_64`.

---

## what i take from this

- **contracts beat chatter.** spending seven minutes upfront on `docs/ARCHITECTURE.md` and `src/common.blood` let 11 agents ship 14 modules in 10 minutes with almost zero merge pain.
- **typed effects make agents dramatically better testers.** when `needs { http.Client, std.sys.Fs }` is enforced by the compiler, subagents don't invent half-broken mocks — they drop in `MemFs` and `http.Client.Stub` and test the real code path.
- **separate the builder from the judge.** every single one of the 12 real bugs (`BUG-01` through `BUG-12`) was found by an independent QA agent running the compiled binary against real `uv 0.13.6` on live PyPI. none of them were caught by the worker that wrote the module.
- **never trust `rc=0` alone.** `uv export --format pylock.toml` (`BUG-10`) and `uv pip tree --format json` (`BUG-12`) both returned exit code `0` while outputting the wrong format. assert on stdout structure, `diff -u` on mutated files, and real Python imports in `.venv`.
- **blood 0.0.20 is already weirdly capable.** compiling 37,839 lines of systems code into a 5.80 MB zero-GC, zero-`unsafe` native binary that beats Rust `uv` on cold CLI startup and RAM — on a `0.0.20` compiler — is not a toy language result.
- **honest benchmarks earn trust.** showing the 31× loss on serial wheel extraction right next to the 10.9× win on `cache size` and the 9.3× smaller binary is the difference between a real engineering report and hype.

---

## links

- **GitHub repository:** [github.com/wired-layer-co-labs/uv-blood](https://github.com/wired-layer-co-labs/uv-blood)
- **GitHub release (`v0.13.6`):** [github.com/wired-layer-co-labs/uv-blood/releases/tag/v0.13.6](https://github.com/wired-layer-co-labs/uv-blood/releases/tag/v0.13.6)
- **Live site & interactive benchmarks:** [uv-blood.wired.rs](https://uv-blood.wired.rs/)
- **Pass 5 FINAL QA report (147/147):** [docs/QA-REPORT.md](https://github.com/wired-layer-co-labs/uv-blood/blob/main/docs/QA-REPORT.md)
- **Blood language:** [blood-lang.org](https://blood-lang.org/) · [github.com/anomalyco/blood](https://github.com/anomalyco/blood)
