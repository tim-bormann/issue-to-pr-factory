// Past runs for the cockpit's History (ADR 0011): one issue's sessions and steps split into runs, what each run
// ended in on GitHub, and how long the owner was waited for. Pure, apart from historyList, which reads the log folder.
// The cockpit's routes read GitHub and the logs; historyRuns and issueHistory join what they read.
import { addUp } from './usage.mjs';
import { issueLogs } from './sessions.mjs';
import { thread, isStop, isUsageLimitWait, stopLabel, stoppedStage, pullRequestOf, isPushed, isWriteup, reasonOf, blockersOf } from './thread.mjs';
import { MERGED_BY_AUTO_MERGE } from './comments.mjs';
import { isBot } from './accounts.mjs';
/** @import { Who } from './accounts.mjs' */

/** @typedef {NonNullable<ReturnType<typeof import('./sessions.mjs').issueLog>>} IssueLog */
/** @typedef {IssueLog['sessions'][number]} Session */
/** @typedef {IssueLog['steps'][number]} Step */

/**
 * One run of the factory on an issue, from its logs. Times are in ms. `nextAt` is when the issue's next run started,
 * null for its last. `stage` is null when the logs cannot tell (no setup step with a stage, no session): stageOf decides.
 * `limited` tells whether its last session stopped at the usage limit. `usage.denials` counts the refusals of its sessions
 * without a result too, so it is the length of refusalsIn's list.
 * @typedef {{ issue: number, index: number, startedAt: number, endedAt: number, nextAt: number | null, stage: string | null,
 *   sessions: Session[], steps: Step[], usage: ReturnType<typeof addUp>, limited: boolean }} HistoryRun
 */

/**
 * What a run ended in on GitHub. `stage` on a stop is the one its heading names, null for a stop that did not start;
 * `questions` the texts of a not-clear stop's questions (blockersOf), empty for any other stop.
 * @typedef {{ kind: 'pull request', url: string } | { kind: 'stopped', label: string, stage: string | null, questions: string[] }
 *   | { kind: 'write-up' } | { kind: 'pushed' } | { kind: 'usage limit' } | { kind: 'unknown' }} Outcome
 */

/** The stages a run can have, and the outcome kinds: what the page may filter by. */
export const STAGES = ['implement', 'explore', 'review', 'merge'];
export const OUTCOMES = ['pull request', 'stopped', 'write-up', 'pushed', 'usage limit', 'unknown'];

// The stage a session's name tells. merge and fix run in other stages too, so they tell nothing.
const STAGE_OF = { gate: 'implement', implement: 'implement', explore: 'explore', rework: 'review' };

// Older logs have no stage on the setup step: the first session that tells; only merge or fix sessions → merge.
const stageFrom = (setup, sessions) => {
  if (typeof setup?.stage === 'string') return setup.stage;
  const telling = sessions.find((s) => STAGE_OF[s.name]);
  if (telling) return STAGE_OF[telling.name];
  return sessions.length ? 'merge' : null;
};

// What a run's sessions used. One without a result has no usage, but its log may still tell refusals.
const usageIn = (sessions) => {
  const usage = addUp(sessions.map((s) => s.usage));
  return { ...usage, denials: sessions.reduce((n, s) => n + (s.usage ? 0 : s.refusals?.length ?? 0), usage.denials) };
};

/**
 * Splits one issue's sessions and steps into runs, oldest first. Every run times its setup step before its first
 * session, so a run starts at each setup step, and the steps and sessions after it belong to it. A session with
 * seq 1 starts a run too when the run so far already had one (older logs, without setup steps).
 * @param {number} issue
 * @param {IssueLog} log
 * @returns {HistoryRun[]} empty when the log has nothing
 */
export function runsOf(issue, log) {
  // Steps first, so a setup step and a session in the same ms keep their order: the setup comes before.
  /** @type {{ step?: Step, session?: Session, at: number, end: number }[]} */
  const events = [
    ...log.steps.map((s) => ({ step: s, at: Date.parse(s.start), end: Date.parse(s.start) + (Number(s.ms) || 0) })),
    ...log.sessions.map((s) => ({ session: s, at: s.at, end: s.at + (s.usage?.durationMs ?? 0) })),
  ];
  const timed = events.filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
  /** @type {{ startedAt: number, endedAt: number, sessions: Session[], steps: Step[], hadFirst: boolean }[]} */
  const parts = [];
  for (const e of timed) {
    const cur = parts.at(-1);
    const starts = !cur || e.step?.step === 'setup' || (e.session?.seq === 1 && cur.hadFirst);
    const run = starts ? { startedAt: e.at, endedAt: e.end, sessions: [], steps: [], hadFirst: false } : cur;
    if (starts) parts.push(run);
    if (e.step) run.steps.push(e.step);
    else {
      run.sessions.push(e.session);
      if (e.session.seq === 1) run.hadFirst = true;
    }
    run.endedAt = Math.max(run.endedAt, e.end);
  }
  return parts.map(({ startedAt, endedAt, sessions, steps }, i) => ({
    issue, index: i + 1, startedAt, endedAt, nextAt: parts[i + 1]?.startedAt ?? null,
    stage: stageFrom(steps.find((s) => s.step === 'setup'), sessions),
    sessions, steps, usage: usageIn(sessions), limited: sessions.at(-1)?.limited === true,
  }));
}

/**
 * The tool calls a run's agents were refused, in order, each with the run's stage and its session.
 * @param {Pick<HistoryRun, 'stage' | 'sessions'>} run
 * @returns {import('./cockpit-types.mjs').Refusal[]}
 */
export const refusalsIn = ({ stage, sessions }) =>
  sessions.flatMap((s) => (s.refusals ?? []).map((r) => ({ stage: stage ?? '', session: s.name, ...r })));

// A factory comment → the outcome it tells; null for one that tells none (auto-merge). A usage-limit wait tells
// `usage limit`, which outcomeOf takes only when no other comment of the run tells more.
/** @returns {Outcome | null} */
const outcomeIn = (body) => {
  const url = pullRequestOf(body);
  if (url) return { kind: 'pull request', url };
  if (isStop(body)) return { kind: 'stopped', label: stopLabel(body), stage: stoppedStage(body), questions: blockersOf(body)?.questions ?? [] };
  if (isWriteup(body)) return { kind: 'write-up' };
  if (isPushed(body)) return { kind: 'pushed' };
  if (isUsageLimitWait(body)) return { kind: 'usage limit' };
  return null;
};

/**
 * What a run ended in, and the text of the comment that told it: the owner's first factory comment that tells an
 * outcome, posted from the run's start until the next run's start. A usage-limit wait counts only when no other comment
 * tells; without any, a run whose last session stopped at the usage limit (older runs, a wait that failed to post) ended
 * in `usage limit` too. A pull request's draft reasons are not read here.
 * @param {Pick<HistoryRun, 'startedAt' | 'nextAt'> & { limited?: boolean }} run
 * @param {{ author: string, body: string, at: string }[]} comments on the issue and its factory pull request, any order
 * @param {Who} who the settings (owner, bot, approvers), or one login for all three
 * @returns {{ outcome: Outcome, text: string | null }} `unknown` when no such comment was posted then and the run did not
 *   stop at the limit; `text` is null when no comment told the outcome
 */
export function toldOf(run, comments, who) {
  const until = run.nextAt ?? Infinity;
  const told = thread(comments, who).factory.map((c) => ({ t: Date.parse(c.at), text: String(c.body) }))
    .filter((c) => c.t >= run.startedAt && c.t < until)
    .sort((a, b) => a.t - b.t)
    .map((c) => ({ outcome: outcomeIn(c.text), text: c.text }))
    .filter((c) => c.outcome);
  const wait = told.find((c) => c.outcome.kind === 'usage limit');
  return told.find((c) => c.outcome.kind !== 'usage limit') ?? wait
    ?? { outcome: run.limited ? { kind: 'usage limit' } : { kind: 'unknown' }, text: null };
}

/**
 * What a run ended in (toldOf, without the text).
 * @param {Pick<HistoryRun, 'startedAt' | 'nextAt'> & { limited?: boolean }} run
 * @param {{ author: string, body: string, at: string }[]} comments
 * @param {Who} who the settings (owner, bot, approvers), or one login for all three
 * @returns {Outcome}
 */
export const outcomeOf = (run, comments, who) => toldOf(run, comments, who).outcome;

/**
 * A run's stage: what its logs tell, else the stage its stop comment names when that is one of STAGES (the CI stop
 * is headed `(CI)`), else merge (a merge run that needed no session).
 * @param {Pick<HistoryRun, 'stage'>} run
 * @param {Outcome} outcome
 * @returns {string}
 */
export const stageOf = (run, outcome) => {
  if (run.stage) return run.stage;
  if (outcome.kind === 'stopped' && outcome.stage && STAGES.includes(outcome.stage)) return outcome.stage;
  return 'merge';
};

/**
 * The spans in which an open item carried the needs-human label, oldest first, from its label events. A second label
 * while one is on starts no new span; a removal while none is on is left out. Closing the item ends its wait even
 * when the label stays on (a merged pull request, a closed issue); reopening it with the label on waits again.
 * @param {{ issue: number, event: string, at: string }[]} events the needs-human events of the repo, with the
 *   items' `closed` and `reopened` events, any order
 * @param {number} issue the issue or pull request
 * @returns {{ from: number, to: number | null }[]} times in ms; `to` is null while the item still waits
 */
export function waitsOf(events, issue) {
  /** @type {{ from: number, to: number | null }[]} */
  const waits = [];
  const mine = events.filter((e) => e.issue === issue).map((e) => ({ event: e.event, t: Date.parse(e.at) })).sort((a, b) => a.t - b.t);
  let labelled = false, closed = false;
  for (const { event, t } of mine) {
    if (event === 'labeled') labelled = true;
    if (event === 'unlabeled') labelled = false;
    if (event === 'closed') closed = true;
    if (event === 'reopened') closed = false;
    const open = waits.at(-1)?.to === null, waiting = labelled && !closed;
    if (waiting && !open) waits.push({ from: t, to: null });
    if (!waiting && open) waits[waits.length - 1].to = t;
  }
  return waits;
}

/**
 * Every issue's runs under a target's logs folder, newest first, each without its sessions and steps but with
 * how many it had. Reads the folder.
 * @param {string} logsDir the target's logs folder
 * @param {ReturnType<typeof import('./sessions.mjs').logCache>} [cache] keeps each log's parse between calls (issueLogs)
 * @returns {(Omit<HistoryRun, 'sessions' | 'steps'> & { sessionCount: number, stepCount: number })[]} empty when there are no logs
 */
export function historyList(logsDir, cache) {
  return (issueLogs(logsDir, cache) ?? []).flatMap(({ issue, log }) => runsOf(issue, log))
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(({ sessions, steps, ...run }) => ({ ...run, sessionCount: sessions.length, stepCount: steps.length }));
}

/**
 * The comments that tell an issue's runs: those on the issue, and on its factory pull request, which review and merge
 * runs post on. The pull request is the one the owner's newest "Pull request:" comment on the issue names.
 * @template {{ author: string, body: string, at: string, on: number }} C
 * @param {C[]} all every comment of the repo, as listAllIssueComments gives them
 * @param {number} issue
 * @param {Who} who the settings (owner, bot, approvers), or one login for all three
 * @returns {{ pullRequest: { number: number, url: string } | null, comments: C[] }} pullRequest is null when there is none
 */
export function issueComments(all, issue, who) {
  const url = thread(all.filter((c) => c.on === issue), who).pullRequest();
  const number = Number(/\/pull\/(\d+)$/.exec(url ?? '')?.[1] ?? Number.NaN);
  const pullRequest = Number.isInteger(number) ? { number, url } : null;
  return { pullRequest, comments: all.filter((c) => c.on === issue || c.on === pullRequest?.number) };
}

/**
 * The history list: each run of historyList with its issue's title, its outcome and its stage, in the order given.
 * The filters apply after stageOf, so a run whose logs tell no stage is found by the stage its stop names.
 * @template {Omit<HistoryRun, 'sessions' | 'steps'>} R
 * @param {R[]} list historyList's runs
 * @param {{ author: string, body: string, at: string, on: number }[]} all every comment of the repo
 * @param {Map<number, string>} titles each issue's title, by number
 * @param {Who} who the settings (owner, bot, approvers), or one login for all three
 * @param {{ stage?: string | null, outcome?: string | null }} [only] null or left out keeps every run
 * @returns {(R & { title: string | null, stage: string, outcome: Outcome })[]} title is null when titles lacks the issue
 */
export function historyRuns(list, all, titles, who, { stage = null, outcome = null } = {}) {
  /** @type {Map<number, typeof all>} */
  const byIssue = new Map();
  return list.map((run) => {
    if (!byIssue.has(run.issue)) byIssue.set(run.issue, issueComments(all, run.issue, who).comments);
    const told = outcomeOf(run, byIssue.get(run.issue), who);
    return { ...run, title: titles.get(run.issue) ?? null, stage: stageOf(run, told), outcome: told };
  }).filter((run) => (stage === null || run.stage === stage) && (outcome === null || run.outcome.kind === outcome));
}

/**
 * One issue's history: its runs in full, each with its outcome, the text that told it, a stop's reason, its stage, and
 * the spans the owner was waited for on the issue or its pull request that started from the run's start until the
 * next run's start.
 * @template {{ number: number }} P
 * @param {number} issue
 * @param {HistoryRun[]} runs runsOf the issue's log
 * @param {{ title: string | null, pullRequest: P | null, comments: { author: string, body: string, at: string }[],
 *   events: { issue: number, event: string, at: string }[] }} read what GitHub has on the issue and its pull request
 * @param {Who} who the settings (owner, bot, approvers), or one login for all three
 * @returns {{ issue: number, title: string | null, pullRequest: P | null, runs: (HistoryRun & { stage: string,
 *   outcome: Outcome, text: string | null, detail: string | null, more: string | null,
 *   waits: { from: number, to: number | null }[] })[] }} text, detail and more are null when no comment told the run
 */
export function issueHistory(issue, runs, { title, pullRequest, comments, events }, who) {
  const waits = [...waitsOf(events, issue), ...(pullRequest ? waitsOf(events, pullRequest.number) : [])];
  return { issue, title, pullRequest, runs: runs.map((run) => {
    const { outcome, text } = toldOf(run, comments, who);
    const mine = waits.filter((w) => w.from >= run.startedAt && w.from < (run.nextAt ?? Infinity)).sort((a, b) => a.from - b.from);
    const { detail, more } = outcome.kind === 'stopped' && text !== null ? reasonOf(text) : { detail: null, more: null };
    return { ...run, stage: stageOf(run, outcome), outcome, text, detail, more, waits: mine };
  }) };
}

/**
 * An issue's factory pull request with how it was merged. Who merged it cannot tell auto-merge from a merge by hand:
 * the factory's own comment on the pull request does.
 * @template {{ number: number, url: string }} N
 * @template {object} M
 * @param {N | null} named the pull request issueComments found
 * @param {{ author: string, body: string }[]} itsComments the comments on the pull request
 * @param {M | null} merge when and by whom it was merged
 * @param {Who} who the settings (owner, bot, approvers), or one login for all three
 * @returns {(N & M & { autoMerged: boolean }) | null} null without a named pull request
 */
export function pullRequestWithMerge(named, itsComments, merge, who) {
  if (!named) return null;
  const autoMerged = itsComments.some((c) => isBot(c.author, who) && String(c.body).startsWith(MERGED_BY_AUTO_MERGE));
  return { ...named, ...merge, autoMerged };
}
