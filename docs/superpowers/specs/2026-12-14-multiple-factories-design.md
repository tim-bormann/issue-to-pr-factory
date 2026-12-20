# Several factories on one repo

Status: design, awaiting approval. Brainstormed 2026-12-14 and 2026-12-16.

## Why

More than one person runs a factory against the same target repo, each on their own PC with their own
Claude usage. Dennis and Tim share the work; each spends only their own usage, on work they agreed to.

## Goals

- Each factory posts as its own GitHub machine account (`dennis-factory`, `tim-factory`), owned by one person.
- Any collaborator sends an issue to a factory by assigning it that factory's account.
- Each factory owner decides whose labels, edits and comments their factory trusts.
- With one factory and no new settings, the factory behaves exactly as today.

## Non-goals

- People who are not collaborators of the repo. They never count, even on a public repo.
- Repo roles read from GitHub. A personal repo knows only owner and collaborator; a list in settings is enough.
- Special handling for an issue assigned to two factories (see "Claiming").
- Branch names per factory. `factory/issue-<n>` stays; `lib/names.mjs` is not touched.

## Anti-goals

- A collaborator spending someone else's Claude usage without that person's consent.
- Text from someone a factory does not trust reaching its agents' prompts.
- One factory touching another factory's running or stopped issues.

## What GitHub allows (Terms of Service B.3, effective April 27, 2026)

- A machine account is set up by hand by one person, used only for automated tasks. One free machine
  account per person, besides their personal account.
- Several people may direct a machine account; its owner answers for what it does.
- A login is never shared: each bot's `gh` login stays on its owner's PC.
- Not confirmed: whether a machine account added as a collaborator on a personal repo needs a paid seat.

## Decisions

1. **Trust is per factory.** A new setting `approvers` in `local.mjs`, default `[owner]`. Tim adds Dennis only if
   he wants Dennis's labels to spend his usage.
2. **Approvers count everywhere the owner counts today:** the trigger labels (`agent:implement`, `agent:explore`,
   `agent:review`, `agent:merge`), the "issue text or title changed after the label" park
   (`lib/eligibility.mjs:59-65`), and the comments agents see (`promptInput`, `lib/eligibility.mjs:84`).
   Comments from collaborators who are not approvers never reach the agents and do not park anything.
3. **The factory knows two accounts.** `owner` is the person: their normal `gh` login (`~/.config/gh`).
   `bot` is a new setting in `local.mjs`: the machine account, logged in to its own folder
   (`GH_CONFIG_DIR=~/.config/gh/factory`). Under `~/.config/gh/` on purpose: Claude Code's sandbox already hides
   that folder, and agents' bwrap does not mount it. `preflight` checks both logins (`lib/loop.mjs:258` checks
   `owner` today). The factory's own comments are the bot's 🏭 comments, and a factory pull request
   (`lib/conflicts.mjs:10`) is one the bot opened. `stops.mjs` and the skills need `bot` as a setting: they run
   `gh` as the person, so `gh` cannot tell them the bot.
4. **Assignment routes, it does not trust.** A factory takes only issues assigned to its bot. Who assigned it
   does not matter: nothing runs until an approver's label is on it.
5. **Claiming.** GitHub allows up to 10 assignees, so two bots can be on one issue. The first factory to add
   `agent:in-progress` has it; the other skips items with a state label (`lib/eligibility.mjs:42`). If both poll
   within seconds, the second push to `factory/issue-<n>` is rejected and that issue is parked. Rare, nothing lost.
6. **Each factory sees only its own items** for the restart cleanup (`lib/loop.mjs:22` today resets every
   `agent:in-progress` issue: with two factories, a restart would grab the other's running issue), the inbox
   (`lib/inbox.mjs`, `lib/stops.mjs`), counts and stats.
7. **Who acts as whom.** What the factory does by itself (comments, pull requests, state labels, pushes) goes
   through the bot's folder: every `gh` call in `lib/github.mjs` (`run('gh', …)` at lines 127 and 220), and the
   factory's own git in `lib/workspace.mjs`, which today pushes with the person's git credentials. What the person
   does (cockpit buttons: approve, retry, setup approval, backlog; skills; the terminal) goes through the person's
   own `gh` login, so it shows on GitHub under their name and counts as an approver's.
8. **The bot's own labels count for its own factory.** Explore promotes a safe issue by adding `agent:implement`
   itself (`lib/stages.mjs:330`); that must keep working. The bot posts only 🏭 comments, so nothing new reaches
   prompts. Another factory never trusts this bot unless its owner lists it.

## Approaches

- **A. One change for everything.** One large draft pull request mixing trust rules and routing: hard to review.
- **B. Two steps, each safe to merge.** Chosen: step 1 changes no behaviour for one factory and carries the
  protected files; step 2 adds routing and needs no protected trust file.
- **C. A label per factory** (`agent:implement:tim`) instead of assignment. Dropped: a label per factory and
  trigger, `targets/` changes, and against the assignment idea.

## Step 1: split `owner` into approvers and bot

- `approvers` (null = `[owner]`) and `bot` (null = `owner`, today's single-account setup) in `config.mjs`,
  resolved in `lib/settings.mjs`. Trusted = approvers plus bot.
- The `gh` adapter gets two callers: one with the bot's `GH_CONFIG_DIR`, used by the loop and stages; one with
  the person's, used by the cockpit actions. With `bot` unset both are the person's, as today.
- `lib/workspace.mjs`: the factory's own git pushes with the bot's credentials (`gh auth git-credential` with the
  bot's `GH_CONFIG_DIR`). Confirm how the person's `~/.gitconfig` helper is set up first.
- `lib/thread.mjs` `thread(comments, owner)` splits who is whom: the factory's comments are the bot's 🏭 ones;
  "the owner's own words" (`own`, setup approvals, answers to stops) are approvers' comments.
  Every caller (stages, loop, run, inbox, stops, counts, stats-data, history, cockpit-api, cockpit-actions,
  conflicts) passes both.
- `lib/eligibility.mjs`: `same(x, cfg.owner)` becomes "x is an approver".
- Protected files that change: `lib/eligibility.mjs`, `config.mjs`, `lib/workspace.mjs`. The pull request is a draft.
- Tests: unit tests for approvers and bot in eligibility and thread; a behaviour test where the fake `gh`
  answers as the bot for the factory and as the owner for a cockpit approve, and explore's own
  `agent:implement` still starts implement. Existing tests where the owner is also the `gh` login keep passing unchanged.

## Step 2: route by assignee

- `lib/github.mjs` reads assignees in the candidate query; `test/behavior/fakes/gh.mjs` learns the field and
  `test/behavior/fake-gh.test.mjs` gets a contract test.
- An item not assigned to the bot is skipped (a pure decision next to `classify`, outside the protected files
  if it fits; otherwise list `lib/eligibility.mjs`).
- Restart cleanup, inbox, stops, counts and stats look only at items assigned to the bot.
- Pull requests: a factory pull request is the bot's (step 1), so no assignee is needed on it.
- Behaviour test: two factories' items in one fake repo; each touches only its own; a restart does not reset the
  other's `agent:in-progress` issue.
- With one factory: the owner must now assign issues to the bot. The README's "Getting started" says so.

## Setup for each person (README)

Sign up the bot by hand, turn on 2FA, invite it as a collaborator and accept,
`GH_CONFIG_DIR=~/.config/gh/factory gh auth login` as the bot (browser flow or a classic token with `repo`;
fine-grained tokens do not reach another person's repo), set `bot` in `local.mjs`, and say in the bot's
profile who owns it. The person's own `gh` login stays as it is.

## Left to the builder

- How the two `gh` callers are passed around, and how tests set them.
- Whether the assignee check is its own small module or sits in `lib/eligibility.mjs`.
- Wording of log lines and of the README section.
