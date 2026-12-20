// The cockpit's live state, built from the log lines the terminal reads (ADR 0002). No I/O.
// The lines are read through lib/log-lines.mjs, which writes them too.
import { readPhase, readWarning, readWarningTarget, readCheck, readWait, check, readRunStarted, readSession, readStep, readChecksFailed, readRunEnd, readUsage } from './log-lines.mjs';
import { when } from './limit.mjs';

/** @typedef {import('./cockpit-types.mjs').Run} Run */
/** @typedef {import('./cockpit-types.mjs').CockpitState} CockpitState */

const KEEP_ENDED = 20;
const KEEP_ACTIVITY = 50;

// The poll line as the next check line (lib/loop.mjs) will say it during a wait: its count, then "usage limit until"
// the reset (the time alone when it is the day of `at`), then the plan usage of the old line. An older wait is replaced.
function withWait(poll, { date, time }, at) {
  const { running, plan } = readCheck(poll ?? '0 eligible') ?? { running: 0, plan: null };
  return check({ running, until: date === when(at).slice(0, 10) ? time : `${date} ${time}`, plan: plan ?? '' });
}

// What one session used, read from its usage text. A local run's tokens and cost mean nothing, so it
// gives only its denied calls.
function usageOf(text) {
  const u = { tokensIn: 0, cachedIn: 0, tokensOut: 0, costUsd: 0, denials: 0 };
  const parts = readUsage(text);
  const local = parts.some((p) => p.kind === 'local');
  for (const p of parts) {
    if (p.kind === 'denied') u.denials = p.n;
    else if (local) continue;
    else if (p.kind === 'in') {
      u.tokensIn = p.tokens;
      u.cachedIn = p.cached ? Math.round((p.tokens * p.cached) / 100) : 0;
    } else if (p.kind === 'out') u.tokensOut = p.tokens;
    else if (p.kind === 'cost') u.costUsd = p.usd;
  }
  return u;
}

/** @returns {Run} */
const newRun = ({ issue, target, stage, title }, repo, at) => ({
  issue, ...(target !== undefined ? { target } : {}), ...(repo !== undefined ? { repo } : {}), stage, title, status: 'running', startedAt: at, session: null, step: null, lastStepAt: null, endedAt: null, end: null,
  costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, denials: 0, sessions: 0, steps: [], activity: [],
});

const order = (a, b) => (a.status === 'running') !== (b.status === 'running')
  ? (a.status === 'running' ? -1 : 1)
  : a.status === 'running' ? a.startedAt - b.startedAt : /** @type {number} */ (b.endedAt) - /** @type {number} */ (a.endedAt);

/**
 * The cockpit's state, fed one log line at a time.
 * `feed(msg, at)` reads the first line of a log message logged at `at` (ms) and returns whether the state changed;
 * lines for an issue with no running run in their target, and lines that match nothing, change nothing. Runs are kept by
 * target and issue, so #12 in two targets is two runs.
 * `state()` returns a fresh copy: running runs first (oldest first), then at most 20 ended runs, newest first.
 * `nextCheckAt` is the last check line's time plus `pollSec` as it was then (a function is read at each check line, so a
 * pollSec changed on the Settings page counts from the next one); null before the first, once stopping, and with no pollSec.
 * @param {{ repo: string, repos?: Record<string, string>, pollSec?: number | (() => number) }} opts `repo` is what the page's header
 *   says; `repos` gives each served target's repo (`owner/name`), which its runs then carry; with it the state has `targets` and `warningTargets`
 * @returns {{ feed: (msg: string, at: number) => boolean, state: () => CockpitState }}
 */
export function cockpit({ repo, repos, pollSec }) {
  /** @type {CockpitState['phase']} */
  let phase = 'starting';
  /** @type {string[]} */
  const warnings = [];
  /** @type {(string | null)[]} */
  const warningTargets = []; // the served target each warning is about, at the same place in the list
  const targets = Object.entries(repos ?? {}).map(([target, its]) => ({ target, repo: its }));
  /** @type {string | null} */
  let poll = null;
  /** @type {number | null} */
  let nextAt = null;
  // Runs by target and issue: #12 in two targets is two runs. A line that names no target has the key of none.
  /** @type {Map<string, Run>} */
  const runs = new Map();
  /** @param {{ issue: number, target?: string }} l */
  const keyOf = ({ issue, target }) => `${target ?? ''}#${issue}`;

  const running = (l) => {
    const r = runs.get(keyOf(l));
    return r?.status === 'running' ? r : null;
  };

  const end = (l, status, text, at) => {
    const r = running(l);
    if (!r) return false;
    Object.assign(r, { status, end: text ?? null, endedAt: at, session: null });
    const ended = [...runs.values()].filter((x) => x.status !== 'running').sort(order);
    for (const old of ended.slice(KEEP_ENDED)) runs.delete(keyOf(old));
    return true;
  };

  const setPhase = (next) => {
    if (next === phase) return false;
    phase = next;
    return true;
  };

  // A run's line: the run must be running, or the line changes nothing.
  const onRun = (fn) => (l, at) => {
    const r = running(l);
    return r ? fn(r, l, at) : false;
  };

  // Each reader, and what its line does to the state. First match wins; the order matters ("factory step" is a step).
  /** @type {[(line: string) => any, (l: any, at: number, line: string) => boolean][]} */
  const rules = [
    [readPhase, (p) => setPhase(p === 'started' ? 'running' : p)],
    [readWarning, (text, _, line) => {
      const target = readWarningTarget(line);
      warnings.push(text);
      warningTargets.push(targets.some((t) => t.target === target) ? target : null);
      return true;
    }],
    // The same line again still moves the next check on, so the page hears of it.
    [readCheck, (_, at, line) => {
      const sec = typeof pollSec === 'function' ? pollSec() : pollSec;
      const next = sec === undefined ? null : at + sec * 1000;
      if (line === poll && next === nextAt) return false;
      poll = line;
      nextAt = next;
      return true;
    }],
    [readWait, (w, at) => {
      const next = withWait(poll, w, at);
      if (next === poll) return false;
      poll = next;
      return true;
    }],
    [readRunStarted, (l, at) => {
      if (running(l)) return false;
      runs.delete(keyOf(l));
      runs.set(keyOf(l), newRun(l, repos?.[l.target ?? ''], at));
      return true;
    }],
    [readSession, onRun((r, l, at) => {
      if (l.event === 'started') {
        r.session = l.name;
        r.steps.push({ name: l.name, kind: 'agent', at, failed: false });
        return true;
      }
      const u = usageOf(l.usage);
      r.sessions += 1;
      r.tokensIn += u.tokensIn;
      r.cachedIn += u.cachedIn;
      r.tokensOut += u.tokensOut;
      r.costUsd = Math.round((r.costUsd + u.costUsd) * 100) / 100;
      r.denials += u.denials;
      r.session = null;
      return true;
    })],
    [readStep, onRun((r, l, at) => {
      r.step = l.text;
      r.lastStepAt = at;
      if (l.name === 'factory') r.steps.push({ name: l.text, kind: 'factory', at, failed: false });
      else r.session = l.name;
      r.activity.push({ session: l.name, text: l.text, at });
      if (r.activity.length > KEEP_ACTIVITY) r.activity.splice(0, r.activity.length - KEEP_ACTIVITY);
      return true;
    })],
    [readChecksFailed, onRun((r) => {
      const last = r.steps.at(-1);
      if (!last) return false;
      last.failed = true;
      return true;
    })],
    // The usage limit has no detail: the words say why the run stopped.
    [readRunEnd, (l, at) => end(l, l.end, l.detail ?? (l.end === 'parked' ? l.word : null), at)],
  ];

  /** @param {string} line @param {number} at */
  const read = (line, at) => {
    for (const [reader, apply] of rules) {
      const l = reader(line);
      if (l !== null) return apply(l, at, line);
    }
    return false;
  };

  return {
    feed: (msg, at) => read(String(msg).split('\n')[0], at),
    state: () => ({ repo, ...(repos ? { targets: targets.map((t) => ({ ...t })), warningTargets: [...warningTargets] } : {}), phase, warnings: [...warnings], poll,
      nextCheckAt: phase === 'stopping' || phase === 'stopped' ? null : nextAt, runs: [...runs.values()].sort(order).map((r) => ({
      ...r, steps: r.steps.map((x) => ({ ...x })), activity: r.activity.map((x) => ({ ...x })),
    })) }),
  };
}
