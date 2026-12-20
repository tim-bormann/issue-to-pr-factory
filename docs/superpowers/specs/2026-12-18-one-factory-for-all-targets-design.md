# One factory for all targets

Status: design, awaiting approval. Brainstormed 2026-12-18. Decision: [ADR 0012](../../adr/0012-one-factory-serves-every-target.md).

## Why

Dennis starts one terminal per project to keep every project moving: three today, and more to come. Starting
a factory per project does not scale. One `npm start` should serve every target.

**Success:** one command, one terminal and one cockpit link serve all targets. Adding a target means adding its
file to `targets/`, and nothing else changes in how the factory is started.

## Goals

- `npm start` serves every target in `targets/` but the paused ones; `npm start -- a b` serves only those, paused or not.
- Agent sessions and check runs are limited across all targets, because they share one Claude plan and one CPU:
  one `maxParallel`, one usage-limit wait, one `maxParallelChecks`.
- Free slots go to targets in turns, so one busy repo does not take every slot.
- Each target stays as isolated as today: its own settings, run folder, clones, worktrees, setup, checks,
  held-out checks and sandbox reads.
- An error from one target halts only that target (#651).
- One cockpit shows every target. Every item is marked with its repo, and the owner can narrow the page to one repo.
- With one target, the factory behaves as today.

## Non-goals

- A limit per target on parallel runs or plan usage. Turns are enough until one target is seen starving the others.
- One GitHub query for all targets. A poll costs about 5–6 calls per target; 10 targets every 5 minutes is
  about 700 calls an hour, far under GitHub's 5000.
- Restarting a halted target without restarting the factory.
- Adding or removing a target while the factory runs: it reads `targets/` at start.
- Changing the cockpit's trust model (ADR 0011): one token, one cookie, the same actions.

## Anti-goals

- Anything of one target reaching another target's agents, setup, checks or prompts: settings, env, sandbox
  reads, held-out tests, issue text.
- A target silently losing a check or protection it had with one factory per target. Today's `local.mjs` picks
  per-target settings by looking at `process.argv`; with `npm start` and no argument that would turn held-out
  checks off without a word (see *Settings*).
- Two runs, or two cockpit actions, on the same issue number of two repos getting mixed up.

## Approaches

- **A. One process, one loop over all targets.** Chosen. Shares the parallel limit, the usage-limit wait and
  the check slots, so the plan and the CPU are used fully without being overloaded. Cost: the most code, since
  runs, the cockpit and the log lines are keyed by issue number alone today.
- **B. One command that starts today's factories as child processes.** Little change to the core, but nothing is
  shared: each child starts its own `maxParallel` sessions on the same plan, worse with every project. Merging N
  cockpits (N tokens, N live streams) into one page is more work than it looks.
- **C. A script that opens N factories.** Fixes the terminals only. Dropped.

## Design

### What is per target and what is the factory's

| The factory's (one for all) | Each target's (as today) |
|---|---|
| process, terminal, cockpit (one port, one token), Ctrl-C and stop | settings file, `cfg`, run folder `runs/<target>/`, clones, worktrees, logs |
| `maxParallel`, `pollSec`, `maxParallelChecks`, `webPort`, `webHost`, `planUsageUrl` | setup, `setupHosts`, checks, held-out checks, `testFiles`, `env`, sandbox reads, protected lists, `autoMerge` |
| the usage-limit wait (one plan) | its lock `runs/<target>/factory.lock` |
| `owner`, `bot` (one `gh` login each) | `approvers` (may differ per repo), `baseBranch`, triggers, models, turns, time limits, budget |
| `--local` (serves every target on the local model) | its halt (#651) |

The factory takes each served target's existing lock. No new lock: two factories still cannot serve one target,
and an old per-target factory still running blocks that target.

A factory-wide key set in a target file or a target's part of `local.mjs` (today `targets/issue-to-pr-factory.mjs`
sets `webHost` and `webPort`) is a warning while one target is served, and still applies, so nothing breaks on the
day it lands. Serving several targets, it stops the factory at start, naming the file and saying to set it in
`local.mjs`.

### Settings

- `local.mjs` gets a `targets` part: `targets: { 'issue-to-pr-factory': { autoMerge: true, heldOutDir: …, heldOutChecks: … } }`.
  Layer order: defaults, `config.mjs`, `local.mjs`, the target file, the target's part of `local.mjs`, `local.web.json`.
- A name in `targets` with no file in `targets/` stops the factory at start (a typo would otherwise drop a protection).
- `paused: true` in a target's part of `local.mjs` leaves it out of a bare `npm start` (Dennis's choice: not every
  project is worked on all the time). Naming it on the command line serves it anyway. The start line lists the
  paused targets, and the Repos page shows them as paused.
- Migration: today's `local.mjs` reads `process.argv` for the target. The release notes and README say to move those
  blocks into `targets`. My call: the factory also warns at start when `local.mjs` reads `process.argv`, since it
  cannot see that otherwise.
- `local.web.json` stays one file for the factory, as today; the page's settings stay factory-wide.

### The loop

- At start, once: the `gh` logins (`preflight`), the cockpit. Then for every target at the same time: clone, base
  branch, drift and network warnings, labels, `recover`. A target that fails there is halted (#651); the others
  start. If no target starts, the factory exits 1.
- Each poll asks every running target at the same time: candidates, pull requests, open issues, merged pull
  requests, closed stops, cleanup. A slow or failing target does not hold the others up.
- Runs are kept under their target and issue number. A pull request still shares its issue's slot within its target.
- **Turns.** When a slot is free: among the targets whose best waiting item has the highest priority, take the
  target that started a run longest ago (never counts as longest ago), and start its best item (its own order
  stays priority, effort, age). Repeat until no slot is free or nothing waits. The "last started" times live in
  the loop's state, in memory.
- A usage-limit wait from any target stops new runs in all targets until the reset.
- One poll line for the factory: running count, next poll, plan usage.

### Log lines

Log text stays the interface to the terminal screen and the cockpit (ADR 0002). Every line about an issue names
its target first: `job-search #12 implement started`. Lines about one target but no issue (warnings, labels,
`could not list issues`) start with the target too. Factory lines (`factory started`, the poll line) do not.

The readers (`lib/screen.mjs`, `lib/look.mjs`, `lib/cockpit.mjs`) accept the target as optional, so the existing
tests that pass `#12 …` keep passing unchanged. My call: the factory writes the target even when it serves one
target, so there is one format.

The terminal's `k` asks for the issue; with several targets it asks `target #issue` and takes `#issue` alone when
only one running run has that number.

### Cockpit

Server:
- `cockpitRoutes` already works for one `cfg`, with its own caches. My call: one instance per target, and a thin
  layer in front that sends `/api/…/:target/…` to that target's instance and merges the lists for the views that
  show all repos. Little new logic, and caches stay per target.
- The page's state, the inbox, history and stats carry each item's `target` and `repo`.
- Stats for all repos are worked out over all targets' inputs together, not added up: the median time to a pull
  request and the covered time per week do not add. Issues are keyed by target and number there.
- Routes name the target: `/api/runs/:target/:issue/stop`, `/api/items/:target/:n/retry`, and so on.
  Each action runs with that target's `cfg`. An unknown target is a 404.
- `GET /api/targets`: each served target with its repo, base branch, state (`running` or `halted` with the
  error), warnings, and its shown-only settings.

Page:
- **A repo tag on every item:** Live cards, the rail, inbox rows, history rows, the run pages. The tag is the
  target name, next to the issue number (`IssueTag.vue` is the one place that draws it today). Shown only when
  more than one target is served.
- **One repo filter**, in the header, for Live, Inbox, History and Stats: "All repos" or one. Kept in the URL
  (`?repo=<target>`), so a link keeps it. My call: one filter for the whole page rather than one per view;
  it is one control, and narrowing to a repo usually means all views.
- **Stats:** all repos together by default, and one repo with the filter.
- **URLs:** `/run/:target/:issue`, `/history/:target/:issue`.
- **A Repos nav item:** one row per target: repo, base branch, running, queued, stopped, and halted with its error;
  the startup warnings; and the target's shown-only settings, which move here from Settings. Settings keeps the
  factory-wide page settings.
- The status bar's warnings name their target.

The look check compares the page with Claude Design's prototype (`AGENTS.md`). The prototype has no repos yet:
Dennis updates it with Claude Design (repo tag, filter, Repos page, phone and desktop) before the page steps
(his choice). The two page issues wait for it.

Research (NotebookLM, 2026-12-18) backs the shape: one filter for the whole page, defaulting to all repos; a repo
badge on every item; stats both combined and per repo. The filter lives in the URL, read through one store, and
nav links keep it.

### Skills and scripts

`stops.mjs`, `ready.mjs` and `stats.mjs` already go over every target. They read settings through `readSettings`,
so they pick up the `targets` part of `local.mjs` with step 1.

## Steps

Each step is one issue, safe to merge alone: after each, a factory started with one target behaves as before.
Sizes from reading the code (2026-12-18): S is under a day of factory work, M one or two runs, L may need rework.

1. **Per-target part of `local.mjs` (S).** `lib/settings.mjs`: the `targets` part and its layer order, `paused`,
   the unknown-name check, a warning for factory-wide keys per target, the `process.argv` warning. No change to how the
   factory starts. Protected files that change: `config.mjs` (comments for the factory-wide keys).
2. **Log lines name the target (M).** Every issue and target line starts with the target; `lib/screen.mjs`,
   `lib/look.mjs` and `lib/cockpit.mjs` take it as optional. Few behaviour tests match whole `#n` lines; the issue
   lists those that change.
3. **The loop over a list of targets (L).** `factory.mjs` builds one bundle per target (`cfg`, workspace, `gh`,
   its own run board from `lib/runs.mjs`) and the loop polls each bundle at the same time. Runs are keyed by target
   and issue; `maxParallel`, the usage-limit wait and the check slots are shared; turns pick the next target. The
   factory still takes one target on the command line, so nothing changes for the owner. Unit tests of `tick` with
   two bundles: turns, a shared `maxParallel`, a usage-limit wait from one holding the other, #12 in both.
4. **Cockpit server per target (L).** One `cockpitRoutes` per target behind a layer that routes by target and
   merges lists; the page's state keys runs by target and issue; items carry `target` and `repo`; stats for all
   repos as above. `web/src/api.ts` and the stores send the item's target, so the page keeps working. No new look.
5. **Serve several targets (M).** Bare `npm start` serves every unpaused target, several names allowed;
   factory-wide keys in a target file stop it; startup per target at the same time (a target that fails it starts nothing, the others go on; none started
   exits 1); the `k` prompt; the start line names the served and paused targets. Behaviour test with two targets
   in one fake `gh`.
6. **#651: a fatal error halts only its target (M).** Already filed; each target has its own board after step 3.
7. **Page: repo tag, filter, URLs (M).** Waits for the prototype update.
8. **Page: Repos (M).** `GET /api/targets` and the Repos nav item. Waits for the prototype update.
9. **Docs (S).** README (one `npm start`, the `targets` part of `local.mjs`, `paused`, migration),
   `docs/targets.md`, `docs/cockpit.md`, `GLOSSARY.md` (target, turns, paused), ADR 0012's status. The port-taken
   warning stays only for two factories serving different targets.

Order: 1 and 2 in any order, then 3, 4, 5; then 6, 7, 8 in any order (7 and 8 after the prototype); 9 last.
#644 (take only issues assigned to the bot) is independent; it touches the same candidate query and restart
cleanup, so whichever lands second adapts.

## Left to the builder

- How a target's dependencies (`cfg`, workspace, `gh`, its part of the board) are bundled and passed.
- The exact shape of `GET /api/targets` and of the turns state.
- Wording of log lines, warnings and the migration notes.
- The phone layout of the filter and the Repos page, from the updated prototype.
