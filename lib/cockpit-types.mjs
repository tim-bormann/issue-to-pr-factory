// The shapes of the cockpit's state (lib/cockpit.mjs). Typedefs only.

/**
 * A session or factory step of a run, in the order they started; `failed` when the checks after it failed.
 * @typedef {{ name: string, kind: 'agent' | 'factory', at: number, failed: boolean }} RunStep
 */

/**
 * One step line of a run: the session ('factory' for the factory's own), its text and its time.
 * @typedef {{ session: string, text: string, at: number }} Activity
 */

/**
 * One run of the factory on an issue, as the log lines tell it. `target` is the target its lines name, missing when they name none;
 * `repo` is that target's repo (`owner/name`), missing when the factory gave none.
 * @typedef {{ issue: number, target?: string, repo?: string, stage: string, title: string | null, status: 'running' | 'done' | 'parked' | 'failed', startedAt: number, session: string | null, step: string | null, lastStepAt: number | null, endedAt: number | null, end: string | null, costUsd: number, tokensIn: number, cachedIn: number, tokensOut: number, denials: number, sessions: number, steps: RunStep[], activity: Activity[] }} Run
 */

/**
 * The factory's live state for the cockpit page. `repo` names the one repo, or says how many there are. `nextCheckAt`: when the factory next checks GitHub (ms), or null when no check comes.
 * `targets` names the served targets with their repos, and `warningTargets` the target each of `warnings` is about (null for the
 * factory's own); both are missing when the factory gave no repos.
 * @typedef {{ repo: string, targets?: { target: string, repo: string }[], warningTargets?: (string | null)[], phase: 'starting' | 'running' | 'stopping' | 'stopped', warnings: string[], poll: string | null,
 *   nextCheckAt: number | null, runs: Run[] }} CockpitState
 */

/**
 * One cockpit API route (lib/cockpit-api.mjs). `params` holds the path's `:name` parts as numbers, and `:key` and `:target` as text; `body` is the
 * parsed JSON body of a write (`{}` when empty, and for reads). Its answer is sent as JSON; a throw is a 500.
 * @typedef {(req: { params: Record<string, any>, body: any, query: URLSearchParams }) =>
 *   { status: number, body: unknown } | Promise<{ status: number, body: unknown }>} CockpitRoute
 */

/**
 * What a not-clear stop names besides its confidence: the contradictions and wrong claims it lists (first line of
 * each), the scores (`clarity`, `size`, `checkable`) that were 1, and the text of each question it asks (without its lettered options).
 * @typedef {{ contradictions: string[], wrongClaims: string[], low: string[], questions: string[] }} Blockers
 */

/**
 * An open item labelled needs-human (lib/inbox.mjs). `stop`, `label`, `at` and `stage` are null for a hand-set label;
 * `confidence`, `needs` and `blockers` are set for a not-clear stop only, `writeup` for a needs-decision stop only; `reworks` counts the owner's rework comments on it;
 * `worktree` is null when its folder does not exist. `detail` is the reason's first paragraph (or says the label was set by hand),
 * `more` the whole reason when it has more than one paragraph, else null.
 * @typedef {{ number: number, kind: string, title: string, url: string, body: string, stop: string | null,
 *   answers: string[], worktree: string | null, label: string | null, at: string | null, stage: string | null,
 *   confidence: number | null, needs: number | null, reworks: number, draft: boolean, blockers: Blockers | null,
 *   writeup: string | null, detail: string, more: string | null }} Stopped
 */

/**
 * An open issue ready for the owner to approve; `body` is the whole issue body.
 * @typedef {{ number: number, title: string, url: string, priority: string | null, effort: string | null, body: string }} Ready
 */

/**
 * A stop before setup on protected files: the commit to approve (null when the stop names none) and the files it lists.
 * @typedef {Stopped & { sha: string | null, files: string[] }} Setup
 */

/**
 * A labelled item the loop would start or that waits for other issues. `waitsFor` names those issues (`#12`), empty when
 * it only waits for a free slot. `slot` is the issue it runs as: its own number, or for a factory pull request its issue's,
 * so it does not start while that issue runs.
 * @typedef {{ number: number, title: string, url: string, stage: string, priority: string | null, effort: string | null,
 *   waitsFor: string[], slot: number }} Queued
 */

/**
 * Everything that waits for the owner in one target. `backlog` holds the open issues with the backlog label.
 * `queued` is what the factory will take next, in its order. `open` holds the numbers of all open issues.
 * @typedef {{ stopped: Stopped[], ready: Ready[], backlog: Ready[], setup: Setup[], queued: Queued[], open: number[] }} TargetInbox
 */

/**
 * An item of one target in a list of every target's: with the target's name and its repo (`owner/name`).
 * @template T
 * @typedef {T & { target: string, repo: string }} Tagged
 */

/**
 * A target whose GitHub reads failed, so a list of every target's leaves its items out, and why.
 * @typedef {{ target: string, error: string }} Failed
 */

/**
 * Everything that waits for the owner in every target, for the page's inbox: each target's TargetInbox lists together,
 * each item with its target. `open` holds the numbers of the open issues by target name, for the targets read;
 * `failed` the targets left out.
 * @typedef {{ stopped: Tagged<Stopped>[], ready: Tagged<Ready>[], backlog: Tagged<Ready>[], setup: Tagged<Setup>[],
 *   queued: Tagged<Queued>[], open: Record<string, number[]>, failed: Failed[] }} Inbox
 */

/**
 * A route's error answer.
 * @typedef {{ error: string }} ApiError
 */

/**
 * A run in the History list (lib/history.mjs), with the stage and outcome the comments tell; `title` is the issue's,
 * null when gh does not list the issue.
 * @typedef {Omit<ReturnType<typeof import('./history.mjs').historyList>[number], 'stage'>
 *   & { title: string | null, stage: string, outcome: import('./history.mjs').Outcome }} HistoryItem
 */

/**
 * One issue's runs in full, each with the spans the owner was waited for after it started (times in ms), and `text`:
 * the comment that told its outcome, null when none did. `title` is null when gh does not list the issue.
 * `mergedAt` and `mergedBy` are null while the pull request is not merged; `autoMerged` is true when the factory's
 * "Merged by auto-merge" comment is on it. A stopped run with its text has `detail` and `more` from the text (lib/thread.mjs reasonOf);
 * both are null for any other run.
 * @typedef {{ issue: number, title: string | null, pullRequest: { number: number, url: string, mergedAt: string | null,
 *   mergedBy: string | null, autoMerged: boolean } | null,
 *   runs: (Omit<import('./history.mjs').HistoryRun, 'stage'> & { stage: string, outcome: import('./history.mjs').Outcome,
 *   text: string | null, detail: string | null, more: string | null, waits: { from: number, to: number | null }[] })[] }} HistoryIssue
 */

/**
 * A tool call an agent was refused. `input` is its command, path or pattern in one line, '' when the log has none;
 * `reason` is null when the log gives none.
 * @typedef {{ stage: string, session: string, tool: string, input: string, reason: string | null }} Refusal
 */

/**
 * The Stats page's numbers over the last `days` days (lib/stats-data.mjs).
 * @typedef {ReturnType<typeof import('./stats-data.mjs').statsOf> & { days: number }} Stats
 */

/**
 * Every setting with its value, the layer that set it, whether the page may change it and when a change applies
 * (`restart` for every key the page may not change). `fileValue`, on the keys the page may change only, is what the
 * files say: the value a reset goes back to. `perTarget`, on a target's own settings that the page only shows, says the
 * Repos page shows them, not Settings. `restartNeeded` lists the changed keys that run only after a restart.
 * @typedef {{ settings: { key: string, value: unknown, source: Exclude<import('./settings.mjs').Source, 'localTarget'>, editable: boolean,
 *   applies: import('./settings.mjs').Applies, fileValue?: unknown, perTarget?: true }[], restartNeeded: string[] }} Settings
 */

/**
 * One target in `targets/` for the Repos page. `state`: `running` (served), `paused` in local.mjs, `halted` by a fatal error,
 * or `left out`: it could not start, or, with no `error`, was not named when the factory started. `error` is why it halted,
 * could not start or its settings cannot be read. `repo` and `baseBranch` are null when its settings cannot be read, and
 * `settings` is then empty. `warnings` are its startup warnings. `settings` are the ones the page only shows, without the
 * factory-wide ones.
 * @typedef {{ target: string, repo: string | null, baseBranch: string | null, state: 'running' | 'paused' | 'left out' | 'halted',
 *   error: string | null, warnings: string[],
 *   settings: { key: string, value: unknown, source: Settings['settings'][number]['source'] }[] }} TargetInfo
 */

/**
 * The cockpit's addresses for "Open on phone"; the home ones are null when the page is on this machine only.
 * @typedef {{ local: string, home: string | null, homeLink: string | null, fingerprint: string | null }} Access
 */

/**
 * A cockpit route that answers `A`, or an error.
 * @template A
 * @typedef {(req: { params: Record<string, any>, body: any, query: URLSearchParams }) =>
 *   ({ status: 200, body: A } | { status: number, body: ApiError })
 *   | Promise<{ status: 200, body: A } | { status: number, body: ApiError }>} CockpitRouteOf
 */

/**
 * Every route of one target, keyed as cockpitRoutes keys it: the JSON body it takes (`never` for none), the query string it
 * reads (left out when none) and its answer. The routes that name an item answer through CockpitApi, with the target in the path.
 * @typedef {{
 *   'POST /api/runs/:issue/stop': { body: never, answer: { stopped: number } },
 *   'GET /api/runs/:issue/refusals': { body: never, answer: { refusals: Refusal[] } },
 *   'POST /api/factory/stop': { body: never, answer: { step: 'finish' | 'kill' } },
 *   'GET /api/inbox': { body: never, answer: TargetInbox },
 *   'GET /api/history': { body: never, query: { fresh?: 1, stage?: string, outcome?: string }, answer: { runs: HistoryItem[] } },
 *   'GET /api/history/:issue': { body: never, query: { fresh?: 1 }, answer: HistoryIssue },
 *   'GET /api/stats': { body: never, query: { days?: number, fresh?: 1 }, answer: Stats },
 *   'POST /api/items/:n/retry': { body: { answer?: string }, answer: { retried: number } },
 *   'POST /api/issues/:n/approve': { body: { stage: 'implement' | 'explore' }, answer: { approved: number, stage: 'implement' | 'explore' } },
 *   'POST /api/issues/:n/backlog': { body: { backlog: boolean }, answer: { number: number, backlog: boolean } },
 *   'GET /api/items/:n/setup-diff': { body: never, answer: { sha: string, files: string[], diff: string } },
 *   'POST /api/items/:n/approve-setup': { body: { sha: string }, answer: { approvedSetup: number, sha: string } },
 *   'GET /api/settings': { body: never, answer: Settings },
 *   'PATCH /api/settings': { body: Record<string, unknown>, answer: Settings },
 *   'DELETE /api/settings/:key': { body: never, answer: Settings },
 *   'GET /api/access': { body: never, answer: Access },
 * }} TargetApi
 */

/**
 * One target's routes, each typed by its answer in TargetApi.
 * @typedef {{ [K in keyof TargetApi]: CockpitRouteOf<TargetApi[K]['answer']> }} TargetRoutes
 */

/**
 * Every route the cockpit server answers, keyed as cockpitTargets keys it: the JSON body it takes (`never` for none), the
 * query string it reads (left out when none) and its answer. A route that acts on an item names its target.
 * The lists (inbox, history, stats) give every target's together, with `failed` naming the targets left out;
 * the stats with `?target=` give one target's.
 * The server's routes are typed from it (CockpitRoutes), and the page's call() in web/src/api.ts reads it.
 * @typedef {{
 *   'POST /api/runs/:target/:issue/stop': { body: never, answer: { stopped: number } },
 *   'GET /api/runs/:target/:issue/refusals': { body: never, answer: { refusals: Refusal[] } },
 *   'POST /api/factory/stop': { body: never, answer: { step: 'finish' | 'kill' } },
 *   'GET /api/inbox': { body: never, answer: Inbox },
 *   'GET /api/history': { body: never, query: { fresh?: 1, stage?: string, outcome?: string }, answer: { runs: Tagged<HistoryItem>[], failed: Failed[] } },
 *   'GET /api/history/:target/:issue': { body: never, query: { fresh?: 1 }, answer: HistoryIssue },
 *   'GET /api/stats': { body: never, query: { days?: number, fresh?: 1, target?: string }, answer: Stats & { failed?: Failed[] } },
 *   'POST /api/items/:target/:n/retry': { body: { answer?: string }, answer: { retried: number } },
 *   'POST /api/issues/:target/:n/approve': { body: { stage: 'implement' | 'explore' }, answer: { approved: number, stage: 'implement' | 'explore' } },
 *   'POST /api/issues/:target/:n/backlog': { body: { backlog: boolean }, answer: { number: number, backlog: boolean } },
 *   'GET /api/items/:target/:n/setup-diff': { body: never, answer: { sha: string, files: string[], diff: string } },
 *   'POST /api/items/:target/:n/approve-setup': { body: { sha: string }, answer: { approvedSetup: number, sha: string } },
 *   'GET /api/targets': { body: never, answer: { targets: TargetInfo[] } },
 *   'GET /api/settings': { body: never, answer: Settings },
 *   'PATCH /api/settings': { body: Record<string, unknown>, answer: Settings },
 *   'DELETE /api/settings/:key': { body: never, answer: Settings },
 *   'GET /api/access': { body: never, answer: Access },
 * }} CockpitApi
 */

/**
 * The server's routes, each typed by its answer in CockpitApi.
 * @typedef {{ [K in keyof CockpitApi]: CockpitRouteOf<CockpitApi[K]['answer']> }} CockpitRoutes
 */

export {};
