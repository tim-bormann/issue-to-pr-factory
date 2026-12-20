# Glossary

**pull request body**: what the factory writes on its pull request (`lib/pr-body.mjs`): any draft warning, `Closes #n`, the issue's `## Tests that change` list, the agent's summary, the tests changed, the checks and how it was built.
It reads back only the issue number and that list, from its own part between `Closes #n` and `## What changed`.

**last stop / last push**: the last stop is the newest factory comment saying why a run stopped; the next code-changing session is told it. It counts only if it is not older than the last push: the time of the factory's newest comment that is not a stop (the pull request, rework or merge comment). GitHub sets that time; a commit date can be set to anything, so it is never used.

**pinned base**: the base branch's commit, asked from GitHub once at the start of one verify and used for every judgement in it, so a base that moves meanwhile cannot mix two answers.

**setupHosts**: the hosts a target's setup may reach, on port 443, through the factory's proxy (`lib/proxy.mjs`); setup has no other network. `null`, the default, means the full network, with a warning at startup.

**step**: what an agent session does right now, read from claude's event stream (`stepOf` in `lib/agent.mjs`): a command, a read, an edit, another tool, or the model's turn. Logged as `#n <session> step: …`; the screen never prints those lines, it shows the newest one per session in the live footer (`lib/live.mjs`).

**idle limit**: `sessionIdleMin`. A session that starts no new step for that long is stopped as stuck (`no new step for … min`). It stays above `commandMaxMin`, the longest one command may run, because a running command shows no new step.

**maxParallelChecks**: how many check runs (the checks, the held-out checks, the `testFiles` runs on the base) the factory's parallel runs may start at once; the others wait for a free slot (`lib/slots.mjs`). 1 by default, in `lib/settings.mjs`.

**usage-limit wait**: after a session fails at the Claude plan's usage limit (a `rate_limit_event` line from the CLI whose status is not `allowed` or `allowed_warning`, `lib/limit.mjs`), the factory starts no new runs until the reset; the item keeps its trigger label and gets no `agent:needs-human`. Held in memory only (`lib/loop.mjs`).

**halt**: what the factory does to a target after a fatal error from it (`board.halt` in `lib/runs.mjs`): no run of it starts another session, every run not yet parked is parked on GitHub with the error, and only then is each running session stopped. The target starts nothing more until the next start of the factory; the others go on. An error of the factory itself halts every target.

**target**: one repo the factory works on, with its own settings file `targets/<name>.mjs`, run folder, clones, checks and lock. One factory serves every target (ADR 0012); an issue is known by its target and number.

**turns**: how free slots go to the targets (`tickTargets` in `lib/loop.mjs`): among the targets whose best waiting item has the highest priority, the one that started a run longest ago is next. Not the `turns` setting, which limits an agent session.

**paused target**: a target with `paused: true` in its part of `targets` in `local.mjs`: a bare `npm start` leaves it out, `npm start -- <name>` serves it.

**cockpit**: the local web page the factory serves unless `webPort` is null (`lib/web.mjs`): live runs, inbox, history, stats and settings, and it can stop a run or the factory. Opened only through the link the terminal prints (ADR 0011).

**backlog**: an open issue with the plain `backlog` label (`BACKLOG` in `lib/ready.mjs`): kept open to build later, so not ready to approve. Not a factory label: no stage starts or stops on it. The cockpit inbox lists it under the Backlog filter.

**queue**: the labelled items the factory would start or that wait for other issues, in the order the loop takes them (highest priority, then lowest effort, then oldest; `queued` in `lib/inbox.mjs`). The cockpit shows it as Queued in the rail, and as a count on Live on a phone, which has no rail. Worked out from the inbox's cached lists, so it can be up to 15 s old, and it does not know about a usage-limit wait or the free slots. A factory pull request names its issue as its `slot`, since it waits while that issue runs.

**bot**: the factory's own GitHub machine account (`bot` in `local.mjs`), logged in to `gh` in `~/.config/gh/factory`. The factory's comments, labels, pull requests and pushes go out as it; the cockpit's buttons go out as the owner. Unset, the owner is the bot (`lib/accounts.mjs`).

**approvers**: the logins whose trigger labels, issue edits and comments count (`approvers` in `local.mjs`; unset, just the owner). Together with the bot they are the trusted accounts (`isTrusted` in `lib/accounts.mjs`).
