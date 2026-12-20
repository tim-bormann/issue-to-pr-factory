// The cockpit's JSON routes (ADR 0011): what the page's buttons do. Each action is logged as `#<n> cockpit: <what>`.
// One set of routes per target (targetCockpit), behind cockpitTargets: its routes name an item's target, and its lists
// give every target's items together.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { settingsRoutes, targetSettings, bad, notObject, ERROR_MAX } from './cockpit-settings.mjs';
import { inbox } from './inbox.mjs';
import { plan, APPROVE_STAGES } from './cockpit-actions.mjs';
import { BUILT_IN_FILES, BUILT_IN_DIRS } from './brakes.mjs';
import { approveSetup } from './comments.mjs';
import { thread } from './thread.mjs';
import { historyList, historyRuns, issueHistory, pullRequestWithMerge, runsOf, refusalsIn, waitsOf, issueComments, STAGES, OUTCOMES } from './history.mjs';
import { issueLog, issueLogs, logCache, readLog } from './sessions.mjs';
import { statsOf, statsOfAll, lastDays } from './stats-data.mjs';
import { worktreeFor } from './names.mjs';
import { notFound } from './github.mjs';

/** @typedef {import('./cockpit-types.mjs').CockpitRoutes} CockpitRoutes */
/** @typedef {import('./cockpit-types.mjs').TargetRoutes} TargetRoutes */
/** @typedef {import('./cockpit-types.mjs').TargetInbox} TargetInbox */
/** @typedef {import('./cockpit-types.mjs').Failed} Failed */
/** @typedef {import('./cockpit-types.mjs').Stats} Stats */
/** @typedef {import('./cockpit-types.mjs').TargetInfo} TargetInfo */
/** @typedef {Parameters<typeof statsOfAll>[0][number]} StatsInput */
/** @import { Config, Layers } from './settings.mjs' */
/** @import { Gh } from './github.mjs' */
/** @import { Ws } from './workspace.mjs' */

// Several open pages share one read of GitHub for this long.
const INBOX_CACHE_MS = 15_000;
// The history's gh reads (every comment and title; one issue's comments, label events and title) change slowly.
const HISTORY_CACHE_MS = 60_000;
// The stats read every pull request, comment and label event, and change slowly.
const STATS_CACHE_MS = 5 * 60_000;
const ANSWER_MAX = 20_000;

/** A 502 for a failed `gh` call, its message cut to 300 characters. */
const ghFailed = (e) => ({ status: 502, body: { error: `could not read GitHub: ${e?.message ?? e}`.slice(0, ERROR_MAX) } });
/** `a, b or c` */
const oneOf = (xs) => `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`;

/**
 * A gh read that several calls share for `ms`. A failure is never kept. `drop()` forgets the kept answer,
 * so the next call reads again.
 * @template T
 * @param {() => Promise<T>} read
 * @param {number} ms
 * @param {() => number} now
 * @returns {(() => Promise<T>) & { drop: () => void }}
 */
function shared(read, ms, now) {
  /** @type {{ at: number, answer: Promise<T> } | null} */
  let cached = null;
  const get = () => {
    if (cached && now() - cached.at < ms) return cached.answer;
    const entry = { at: now(), answer: read() };
    cached = entry;
    entry.answer.catch(() => { if (cached === entry) cached = null; });
    return entry.answer;
  };
  return Object.assign(get, { drop: () => { cached = null; } });
}

/**
 * The `?days=` of the stats, 30 when left out, or the 400 answer for a value that is not a whole number from 1 to 365.
 * @param {URLSearchParams} query
 */
function daysOf(query) {
  const text = query.get('days') ?? '30';
  const days = /^\d+$/.test(text) ? Number(text) : 0;
  return days < 1 || days > 365 ? bad('days must be a whole number from 1 to 365') : days;
}

/**
 * Whether `?fresh=1` asks to skip the kept gh reads: true, false when left out, or the 400 answer for another value.
 * @param {URLSearchParams} query
 */
function freshOf(query) {
  const fresh = query.get('fresh');
  if (fresh === null) return false;
  return fresh === '1' ? true : bad('fresh must be 1');
}

/**
 * Takes the planned steps on GitHub, in order. A failure says what was already posted, so the owner knows a retry
 * without the answer does the rest.
 * @param {Pick<Gh, 'comment' | 'addLabel' | 'removeLabel'>} gh
 * @param {Config} cfg
 * @param {number} n
 * @param {import('./cockpit-actions.mjs').Step[]} steps
 * @returns {Promise<{ status: number, body: { error: string } } | null>} the 502 answer, or null when every step was done
 */
async function take(gh, cfg, n, steps) {
  let posted = false;
  for (const { comment, add = [], remove = [] } of steps) {
    const todo = [
      ...(comment === undefined ? [] : [{ what: 'post your answer', act: () => gh.comment(cfg, n, comment) }]),
      ...add.map((label) => ({ what: `add ${label}`, act: () => gh.addLabel(cfg, n, label) })),
      ...remove.map((label) => ({ what: `remove ${label}`, act: () => gh.removeLabel(cfg, n, label) })),
    ];
    for (const { what, act } of todo) {
      try {
        await act();
      } catch (e) {
        const error = `${posted ? 'posted your answer, but ' : ''}could not ${what}: ${e?.message ?? e}`;
        return { status: 502, body: { error: error.slice(0, ERROR_MAX) } };
      }
      if (comment !== undefined) posted = true;
    }
  }
  return null;
}

/**
 * One target's routes, keyed like `'POST /api/runs/:issue/stop'`: targetCockpit's routes.
 * @param {Parameters<typeof targetCockpit>[0]} deps
 * @returns {TargetRoutes}
 */
export function cockpitRoutes(deps) {
  return targetCockpit(deps).routes;
}

/**
 * One target's routes, keyed like `'POST /api/runs/:issue/stop'`, and its stats' lists for cockpitTargets to work out
 * the stats of every target together.
 * @param {{ cfg: Config, gh: Pick<Gh, 'listCandidates' | 'listOpenIssues' | 'comment' | 'addLabel' | 'removeLabel' | 'listAllIssueComments' | 'listLabelEvents' | 'listAllPullRequests' | 'listIssueTitles'
 *   | 'listIssueComments' | 'listIssueLabelEvents' | 'issueTitle' | 'repoName' | 'pullRequestMerge'>, board: { stop: (issue: number) => boolean }, log: (line: string) => void, factoryLog?: (line: string) => void,
 *   ws: Pick<Ws, 'paths' | 'protectedDiff'>, now?: () => number,
 *   settings?: { dir: string, file: Config, layers: Layers, others?: { cfg: Config, file: Config, layers: Layers }[] }, writeFile?: (path: string, text: string) => void,
 *   access?: () => { url: string, lanUrl: string | null, lanLink: string | null, fingerprint: string | null },
 *   stopFactory?: () => 'finish' | 'kill', readLogFile?: (file: string) => string | null }} deps
 *   `log` gets the lines about an issue, `factoryLog` those about the factory (stop, settings); `log` when left out.
 *   `now` is the clock for the caches and the stats' period, Date.now when left out.
 *   `settings` is what readSettings gave: `dir` is the factory folder, where local.web.json is written; `others` the other
 *   targets' settings, which a change goes on too;
 *   a change from the page goes on `cfg` itself unless its key applies only after a restart. `writeFile` writes a file, writeFileSync when left out.
 *   `access` gives the server's addresses (startWeb's answer) and the home network certificate's fingerprint.
 *   `stopFactory` does what Ctrl-C does and says which step it took: `finish` (no new runs, the running ones end)
 *   the first time, `kill` (every agent killed, the factory exits) once the factory is already stopping.
 *   `readLogFile` reads one log file's text, readLog when left out.
 * @returns {{ routes: TargetRoutes, statsInput: (days: number, fresh?: boolean) => Promise<StatsInput> }} `statsInput` reads
 *   GitHub and the logs, shared with the stats route for 5 minutes per `days`; it throws when gh fails
 */
export function targetCockpit({ cfg, gh, board, log, factoryLog = log, ws, now = Date.now, settings, writeFile = writeFileSync, access, stopFactory,
  readLogFile = readLog }) {
  /** @type {(() => Promise<TargetInbox>) & { drop: () => void }} */
  const readInbox = shared(() => Promise.all([gh.listCandidates(cfg), gh.listOpenIssues(cfg)])
    .then(([candidates, openIssues]) => inbox({ candidates, openIssues, cfg, exists: existsSync })), INBOX_CACHE_MS, now);
  // The item's setup entry, read again from GitHub (not the cache): a stale page must not approve an old commit.
  const setupOf = async (n) => {
    const candidates = await gh.listCandidates(cfg);
    return { item: candidates.find((c) => c.number === n), setup: inbox({ candidates, openIssues: [], cfg }).setup.find((s) => s.number === n) };
  };
  // The history: runs from the log folder, their outcomes from the comments, the owner's waits from the label events.
  const logsDir = () => join(cfg.runDir, 'logs');
  // Each log file's parse, kept while the file's size and modification time stay the same: a request reads only what changed.
  const logs = logCache(readLogFile);
  // One issue's runs, oldest first; none without logs.
  const runsIn = (issue) => {
    const log = issueLog(join(logsDir(), worktreeFor(issue)), logs);
    return log ? runsOf(issue, log) : [];
  };
  const noRuns = (issue) => ({ status: 404, body: { error: `#${issue} has no run logs` } });
  const readComments = shared(() => gh.listAllIssueComments(cfg), HISTORY_CACHE_MS, now);
  // Every issue's title, by number; an issue gh does not list has none.
  const readTitles = shared(async () => new Map((await gh.listIssueTitles(cfg)).map((i) => [i.number, i.title])), HISTORY_CACHE_MS, now);
  // One run's page asks GitHub about that issue only, and its factory pull request once the issue's comments name it.
  // An issue GitHub no longer has (deleted) has logs but no title, comments or events, as when the repo-wide lists left it out.
  // Only its title read decides that: 410 is a deleted issue; 404 is one only when the repo itself can be read, as a
  // missing repo or one the token cannot see answers 404 for every read too.
  const gone = async (e) => notFound(e) && (/\(HTTP 410\)/.test(String(e?.message ?? e)) || Boolean(await gh.repoName(cfg)));
  const readOne = async (issue) => {
    const [titleRead, mineRead, eventsRead] = await Promise.allSettled([gh.issueTitle(cfg, issue), gh.listIssueComments(cfg, issue), gh.listIssueLabelEvents(cfg, issue)]);
    if (titleRead.status === 'rejected') {
      if (await gone(titleRead.reason)) return { title: null, pullRequest: null, comments: [], events: [] };
      throw titleRead.reason;
    }
    if (mineRead.status === 'rejected') throw mineRead.reason;
    if (eventsRead.status === 'rejected') throw eventsRead.reason;
    const [title, mine, myEvents] = [titleRead.value, mineRead.value, eventsRead.value];
    const { pullRequest: named } = issueComments(mine, issue, cfg);
    const [itsComments, itsEvents, merge] = named
      ? await Promise.all([gh.listIssueComments(cfg, named.number), gh.listIssueLabelEvents(cfg, named.number), gh.pullRequestMerge(cfg, named.number)])
      : [[], [], null];
    const pullRequest = pullRequestWithMerge(named, itsComments, merge, cfg);
    return { title, pullRequest, comments: [...mine, ...itsComments], events: [...myEvents, ...itsEvents] };
  };
  /** @type {Map<number, (() => ReturnType<typeof readOne>) & { drop: () => void }>} */
  const issueReads = new Map();
  const readIssue = (issue, fresh) => {
    if (fresh) issueReads.get(issue)?.drop();
    if (!issueReads.has(issue)) issueReads.set(issue, shared(() => readOne(issue), HISTORY_CACHE_MS, now));
    return issueReads.get(issue)();
  };
  // The stats of the last `days` days: their own read of each gh list and of the logs, shared for 5 minutes per `days`,
  // with the lists they were worked out from.
  /** @type {Map<number, (() => Promise<{ input: StatsInput, stats: Stats }>) & { drop: () => void }>} */
  const statsReads = new Map();
  const readStats = (days, fresh = false) => {
    if (fresh) statsReads.get(days)?.drop();
    if (!statsReads.has(days)) statsReads.set(days, shared(async () => {
      const [prs, comments, events] = await Promise.all([gh.listAllPullRequests(cfg, { author: true }), gh.listAllIssueComments(cfg), gh.listLabelEvents(cfg)]);
      const runs = (issueLogs(logsDir(), logs) ?? []).flatMap(({ issue, log }) => runsOf(issue, log));
      const waits = [...new Set(events.map((e) => e.issue))].flatMap((n) => waitsOf(events, n).map((w) => ({ issue: n, ...w })));
      return { input: { target: cfg.target, prs, comments, runs, waits, cfg },
        stats: { days, ...statsOf({ prs, comments, runs, waits, cfg, ...lastDays(days, now()), now: now() }) } };
    }, STATS_CACHE_MS, now));
    return statsReads.get(days)();
  };
  // A write changes what every read shows: the inbox, and the history and stats too (a retry on a pull request ends a wait
  // on its issue's history), so it forgets every kept read, not only the item's.
  const dropReads = () => {
    for (const read of [readInbox, readComments, readTitles]) read.drop();
    issueReads.clear();
    statsReads.clear();
  };
  // Runs a GitHub write with the kept reads dropped before it and again once it ended, worked or not: a read that
  // started while the write ran may hold what GitHub had before it.
  /** @template T @param {() => Promise<T>} write @returns {Promise<T>} */
  const writing = async (write) => {
    dropReads();
    try {
      return await write();
    } finally {
      dropReads();
    }
  };
  const notWaiting = (n) => `#${n} is not waiting for a setup approval`;
  // What the setup brake protects (lib/brakes.mjs): the built-in paths and the target's own.
  const protectedPaths = () => [...BUILT_IN_FILES, ...(cfg.protectedFiles ?? []), ...BUILT_IN_DIRS, ...(cfg.protectedDirs ?? [])];
  /** @type {TargetRoutes} */
  const routes = {
    // What `k` does in the terminal: stops the run's session, and the run parks with "stopped by you".
    'POST /api/runs/:issue/stop': ({ params }) => {
      const { issue } = params;
      if (!board.stop(issue)) return { status: 409, body: { error: `#${issue} has no session running` } };
      log(`#${issue} cockpit: stopped`);
      return { status: 200, body: { stopped: issue } };
    },
    // The tool calls the issue's newest run was refused, for Live: from the logs only, no gh. A session's log is written
    // when it ends, just before Live counts its refusals.
    'GET /api/runs/:issue/refusals': ({ params }) => {
      const { issue } = params;
      const run = runsIn(issue).at(-1);
      return run ? { status: 200, body: { refusals: refusalsIn(run) } } : noRuns(issue);
    },
    // What Ctrl-C does in the terminal, and shares its state: the first stop lets the running agents finish, the next kills them.
    'POST /api/factory/stop': () => {
      if (!stopFactory) return { status: 404, body: { error: 'not found' } };
      factoryLog('cockpit: stop the factory');
      return { status: 200, body: { step: stopFactory() } };
    },
    // Everything that waits for the owner: two gh lists, read in parallel and shared for 15 s.
    'GET /api/inbox': async () => {
      try {
        return { status: 200, body: await readInbox() };
      } catch (e) {
        return ghFailed(e);
      }
    },
    // Every past run, newest first, with its stage and outcome; `?stage=` and `?outcome=` keep only those.
    // `?fresh=1` here and on the next two routes reads gh again instead of using the kept reads.
    'GET /api/history': async ({ query }) => {
      const fresh = freshOf(query);
      if (typeof fresh === 'object') return fresh;
      const stage = query.get('stage'), outcome = query.get('outcome');
      if (stage !== null && !STAGES.includes(stage)) return bad(`the stage must be ${oneOf(STAGES)}`);
      if (outcome !== null && !OUTCOMES.includes(outcome)) return bad(`the outcome must be ${oneOf(OUTCOMES)}`);
      if (fresh) for (const read of [readComments, readTitles]) read.drop();
      let all, titles;
      try {
        [all, titles] = await Promise.all([readComments(), readTitles()]);
      } catch (e) {
        return ghFailed(e);
      }
      const runs = historyRuns(historyList(logsDir(), logs), all, titles, cfg, { stage, outcome });
      return { status: 200, body: { runs } };
    },
    // One issue's runs in full: sessions with their output, steps, outcome with the text of the comment that told it, and the spans the owner was waited for after each run started.
    'GET /api/history/:issue': async ({ params, query }) => {
      const fresh = freshOf(query);
      if (typeof fresh === 'object') return fresh;
      const { issue } = params;
      const runs = runsIn(issue);
      if (!runs.length) return noRuns(issue);
      let read;
      try {
        read = await readIssue(issue, fresh);
      } catch (e) {
        return ghFailed(e);
      }
      return { status: 200, body: issueHistory(issue, runs, read, cfg) };
    },
    // The Stats page: pull requests, stops, cost, rework and the owner's waits over the last `?days=` days (30 when left out).
    'GET /api/stats': async ({ query }) => {
      const days = daysOf(query);
      if (typeof days === 'object') return days;
      const fresh = freshOf(query);
      if (typeof fresh === 'object') return fresh;
      try {
        return { status: 200, body: (await readStats(days, fresh)).stats };
      } catch (e) {
        return ghFailed(e);
      }
    },
    // Answer and retry, or just retry: what the owner does by hand. The item is read again, so a stale page or a double click is a 409.
    'POST /api/items/:n/retry': async ({ params, body }) => {
      const { n } = params;
      if (notObject(body)) return bad('send the body as a JSON object');
      const { answer } = /** @type {{ answer?: unknown }} */ (body);
      if (answer !== undefined && typeof answer !== 'string') return bad('the answer must be text');
      if (typeof answer === 'string' && answer.length > ANSWER_MAX) return bad('the answer is longer than 20 000 characters');
      let item;
      try {
        item = (await gh.listCandidates(cfg)).find((c) => c.number === n);
      } catch (e) {
        return ghFailed(e);
      }
      const steps = plan({ kind: 'retry', number: n, answer: /** @type {string | undefined} */ (answer) }, item, cfg);
      if (!Array.isArray(steps)) return { status: 409, body: { error: steps.refuse } };
      const failed = await writing(() => take(gh, cfg, n, steps));
      if (failed) return failed;
      log(`#${n} cockpit: retried${steps.some((s) => s.comment !== undefined) ? ', with an answer' : ''}`);
      return { status: 200, body: { retried: n } };
    },
    // Approve a ready issue for a stage: adds that stage's trigger label, as the owner does by hand.
    'POST /api/issues/:n/approve': async ({ params, body }) => {
      const { n } = params;
      if (notObject(body)) return bad('send the body as a JSON object');
      const { stage } = /** @type {{ stage?: unknown }} */ (body);
      if (typeof stage !== 'string' || !APPROVE_STAGES.includes(stage)) return bad(`the stage must be ${APPROVE_STAGES.join(' or ')}`);
      let issues;
      try {
        issues = await gh.listOpenIssues(cfg);
      } catch (e) {
        return ghFailed(e);
      }
      const open = issues.map((i) => i.number);
      const steps = plan({ kind: 'approve', number: n, stage, open }, issues.find((i) => i.number === n), cfg);
      if (!Array.isArray(steps)) return { status: 409, body: { error: steps.refuse } };
      const failed = await writing(() => take(gh, cfg, n, steps));
      if (failed) return failed;
      log(`#${n} cockpit: approved for ${stage}`);
      return { status: 200, body: { approved: n, stage: /** @type {'implement' | 'explore'} */ (stage) } };
    },
    // Put a ready issue in the backlog, or take it back out: adds or removes the backlog label, as the owner does by hand.
    'POST /api/issues/:n/backlog': async ({ params, body }) => {
      const { n } = params;
      if (notObject(body)) return bad('send the body as a JSON object');
      const { backlog } = /** @type {{ backlog?: unknown }} */ (body);
      if (typeof backlog !== 'boolean') return bad('backlog must be true or false');
      let issues;
      try {
        issues = await gh.listOpenIssues(cfg);
      } catch (e) {
        return ghFailed(e);
      }
      const open = issues.map((i) => i.number);
      const steps = plan({ kind: 'backlog', number: n, backlog, open }, issues.find((i) => i.number === n), cfg);
      if (!Array.isArray(steps)) return { status: 409, body: { error: steps.refuse } };
      const failed = await writing(() => take(gh, cfg, n, steps));
      if (failed) return failed;
      log(`#${n} cockpit: ${backlog ? 'put in the backlog' : 'back to ready'}`);
      return { status: 200, body: { number: n, backlog } };
    },
    // The protected files' diff at the commit the stop before setup names, from the factory's own clone: the branch is not pushed.
    'GET /api/items/:n/setup-diff': async ({ params }) => {
      const { n } = params;
      let setup;
      try {
        ({ setup } = await setupOf(n));
      } catch (e) {
        return ghFailed(e);
      }
      if (!setup?.sha) return { status: 404, body: { error: notWaiting(n) } };
      let diff;
      try {
        diff = await ws.protectedDiff(ws.paths(n).worktree, setup.sha, protectedPaths());
      } catch (e) {
        // The worktree folder is gone, its .git link was changed, or the clone's config was planted: the cause goes to the terminal.
        log(`#${n} cockpit: could not read the setup diff: ${e?.message ?? e}`);
        return { status: 404, body: { error: `the factory's clone has no readable worktree for #${n}; see the terminal` } };
      }
      if (diff === null) return { status: 404, body: { error: `the factory's clone does not have ${setup.sha.slice(0, 7)}` } };
      return { status: 200, body: { sha: setup.sha, files: setup.files, diff } };
    },
    // Approves setup with network for one commit (ADR 0007), with the comment the owner would post by hand.
    // The page enables its button only once the diff was read; the server cannot tell, and does not check it.
    'POST /api/items/:n/approve-setup': async ({ params, body }) => {
      const { n } = params;
      if (notObject(body)) return bad('send the body as a JSON object');
      const { sha } = /** @type {{ sha?: unknown }} */ (body);
      if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) return bad('the sha must be a full commit sha');
      let item, setup;
      try {
        ({ item, setup } = await setupOf(n));
      } catch (e) {
        return ghFailed(e);
      }
      if (!item || !setup) return { status: 409, body: { error: notWaiting(n) } };
      if (setup.sha !== sha) return { status: 409, body: { error: 'the branch moved; read the new diff first' } };
      if (thread(item.comments, cfg).setupApprovals().includes(sha))
        return { status: 409, body: { error: `setup for ${sha.slice(0, 7)} is already approved; retry #${n} to run it` } };
      const failed = await writing(async () => {
        try {
          await gh.comment(cfg, n, approveSetup(sha));
        } catch (e) {
          return { status: 502, body: { error: `could not post the approval: ${e?.message ?? e}`.slice(0, ERROR_MAX) } };
        }
        try {
          await gh.removeLabel(cfg, n, cfg.states.needsHuman);
        } catch (e) {
          return { status: 502, body: { error: `posted the approval, but could not remove ${cfg.states.needsHuman}: ${e?.message ?? e}`.slice(0, ERROR_MAX) } };
        }
        return null;
      });
      if (failed) return failed;
      log(`#${n} cockpit: approved setup for ${sha.slice(0, 7)}`);
      return { status: 200, body: { approvedSetup: n, sha } };
    },
    ...settingsRoutes({ cfg, settings, writeFile, log: factoryLog }),
    // What "Open on phone" needs. homeLink holds the token for the QR code: the caller's cookie already proves they hold it.
    'GET /api/access': () => {
      const a = access?.();
      if (!a) return { status: 404, body: { error: 'the cockpit has no address yet' } };
      const home = a.lanUrl ?? null;
      return { status: 200, body: { local: a.url, home, homeLink: home === null ? null : a.lanLink, fingerprint: home === null ? null : a.fingerprint } };
    },
  };
  return { routes, statsInput: async (days, fresh = false) => (await readStats(days, fresh)).input };
}

/**
 * One target as the Repos page shows it.
 * @param {{ cfg: Config, layers?: Layers } | null} settings null when they cannot be read
 * @param {string | undefined} target
 * @param {Pick<TargetInfo, 'state' | 'error'>} now
 * @param {string[]} [warnings]
 * @returns {TargetInfo}
 */
const targetInfo = (settings, target, now, warnings = []) => ({ target: target ?? '', repo: settings?.cfg.repo ?? null, baseBranch: settings?.cfg.baseBranch ?? null,
  ...now, warnings: [...warnings], settings: settings ? targetSettings(settings.cfg, settings.layers ?? { default: {}, config: {}, local: {}, target: {}, page: {} }) : [] });

/**
 * The routes the cockpit server answers, over every target's own (targetCockpit). A route that acts on an item names its
 * target, like `'POST /api/runs/:target/:issue/stop'`, and goes to that target's routes; an unknown target is a 404.
 * The inbox and history give every target's items together, each with `target` and `repo`; the stats of every target are
 * worked out together, and `?target=` gives one target's. A target whose GitHub reads fail is left out of these lists and
 * named in `failed`; when every target fails, the first one's error is the answer. The factory's own routes (stop,
 * settings, access) are the first target's.
 * @param {{ targets: { cfg: Config, routes: TargetRoutes, statsInput: (days: number, fresh?: boolean) => Promise<StatsInput>,
 *     layers?: Layers, warnings?: () => string[], state?: () => Pick<TargetInfo, 'state' | 'error'> }[],
 *   others?: Awaited<ReturnType<typeof import('./settings.mjs').readOthers>>,
 *   now?: () => number }} opts `targets` in the order their items are listed. For `GET /api/targets`: `layers` is what readSettings
 *   gave, `warnings` the target's startup warnings so far, `state` how it does now (running when left out), and `others` the
 *   targets that are not served (readOthers). `now` is the clock for the stats' period, Date.now when left out
 * @returns {CockpitRoutes}
 */
export function cockpitTargets({ targets, others = [], now = Date.now }) {
  const [first] = targets;
  const noTarget = (name) => ({ status: 404, body: { error: `the factory has no target named ${name}` } });
  const find = (name) => targets.find((t) => t.cfg.target === name);
  /**
   * The route of the item's target, given the item's params.
   * @template {keyof TargetRoutes} K
   * @param {K} key
   * @returns {TargetRoutes[K]}
   */
  const toTarget = (key) => /** @type {any} */ ((req) => {
    const t = find(req.params.target);
    return t ? t.routes[key](req) : noTarget(req.params.target);
  });
  /**
   * Every target's answer to one of its list routes: the bodies of those that worked with their target's name and a
   * function that tags an item with it, the failed ones, and the first failed answer.
   * @param {'GET /api/inbox' | 'GET /api/history'} key
   * @param {URLSearchParams} query
   */
  const everyTarget = async (key, query) => {
    const answers = await Promise.all(targets.map(async (t) => ({ t, answer: await t.routes[key]({ params: {}, body: {}, query }) })));
    const worked = answers.filter(({ answer }) => answer.status === 200);
    const failedAnswers = answers.filter(({ answer }) => answer.status !== 200);
    /** @type {Failed[]} */
    const failed = failedAnswers.map(({ t, answer }) => ({ target: t.cfg.target, error: /** @type {{ error: string }} */ (answer.body).error }));
    const tag = (t) => (item) => ({ ...item, target: t.cfg.target, repo: t.cfg.repo });
    return { worked: worked.map(({ t, answer }) => ({ body: /** @type {any} */ (answer.body), target: t.cfg.target, tag: tag(t) })), failed,
      allFailed: worked.length ? null : /** @type {{ status: number, body: { error: string } }} */ (failedAnswers[0].answer) };
  };
  return {
    'POST /api/runs/:target/:issue/stop': toTarget('POST /api/runs/:issue/stop'),
    'GET /api/runs/:target/:issue/refusals': toTarget('GET /api/runs/:issue/refusals'),
    'POST /api/factory/stop': first.routes['POST /api/factory/stop'],
    'GET /api/inbox': async ({ query }) => {
      const { worked, failed, allFailed } = await everyTarget('GET /api/inbox', query);
      if (allFailed) return allFailed;
      const all = (list) => worked.flatMap(({ body, tag }) => body[list].map(tag));
      return { status: 200, body: { stopped: all('stopped'), ready: all('ready'), backlog: all('backlog'), setup: all('setup'), queued: all('queued'),
        open: Object.fromEntries(worked.map(({ body, target }) => [target, body.open])), failed } };
    },
    'GET /api/history': async ({ query }) => {
      const { worked, failed, allFailed } = await everyTarget('GET /api/history', query);
      if (allFailed) return allFailed;
      const runs = worked.flatMap(({ body, tag }) => body.runs.map(tag)).sort((a, b) => b.startedAt - a.startedAt);
      return { status: 200, body: { runs, failed } };
    },
    'GET /api/history/:target/:issue': toTarget('GET /api/history/:issue'),
    'GET /api/stats': async (req) => {
      const name = req.query.get('target');
      if (name !== null) {
        const t = find(name);
        return t ? t.routes['GET /api/stats'](req) : noTarget(name);
      }
      const days = daysOf(req.query);
      if (typeof days === 'object') return days;
      const fresh = freshOf(req.query);
      if (typeof fresh === 'object') return fresh;
      const reads = await Promise.allSettled(targets.map((t) => t.statsInput(days, fresh)));
      /** @type {Failed[]} */
      const failed = [];
      /** @type {StatsInput[]} */
      const parts = [];
      reads.forEach((r, i) => {
        if (r.status === 'fulfilled') parts.push(r.value);
        else failed.push({ target: targets[i].cfg.target, error: ghFailed(r.reason).body.error });
      });
      if (!parts.length) return { status: 502, body: { error: failed[0].error } };
      return { status: 200, body: { days, ...statsOfAll(parts, { ...lastDays(days, now()), now: now() }), failed } };
    },
    'POST /api/items/:target/:n/retry': toTarget('POST /api/items/:n/retry'),
    'POST /api/issues/:target/:n/approve': toTarget('POST /api/issues/:n/approve'),
    'POST /api/issues/:target/:n/backlog': toTarget('POST /api/issues/:n/backlog'),
    'GET /api/items/:target/:n/setup-diff': toTarget('GET /api/items/:n/setup-diff'),
    'POST /api/items/:target/:n/approve-setup': toTarget('POST /api/items/:n/approve-setup'),
    // Every target in targets/: the served ones as they do now, then the others.
    'GET /api/targets': () => ({ status: 200, body: { targets: [
      ...targets.map(({ cfg, layers, warnings, state }) => targetInfo({ cfg, layers }, cfg.target, state?.() ?? { state: 'running', error: null }, warnings?.())),
      ...others.map(({ target, paused, settings, error }) => targetInfo(settings, target, { state: paused ? 'paused' : 'left out', error }, settings?.warnings)),
    ] } }),
    'GET /api/settings': first.routes['GET /api/settings'],
    'PATCH /api/settings': first.routes['PATCH /api/settings'],
    'DELETE /api/settings/:key': first.routes['DELETE /api/settings/:key'],
    'GET /api/access': first.routes['GET /api/access'],
  };
}
