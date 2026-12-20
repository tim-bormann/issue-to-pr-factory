// The cockpit's Stats (ADR 0011): what stats.mjs prints, over a period and by day or week, as data. Pure.
// Days and weeks are local time; weeks are ISO weeks, Monday first.
import { countPullRequests, groupStops, factoryPulls } from './counts.mjs';
import { thread, isRework } from './thread.mjs';
import { addUp } from './usage.mjs';
import { issueOfBranch } from './names.mjs';

/**
 * What the stats read of a run (runsOf in lib/history.mjs).
 * @typedef {Pick<import('./history.mjs').HistoryRun, 'issue' | 'startedAt' | 'endedAt' | 'stage'>
 *   & { sessions: { at: number, usage: Parameters<typeof addUp>[0][number] }[] }} Run
 */
/** @typedef {Awaited<ReturnType<typeof import('./github.mjs').listAllPullRequests>>[number]} PullRequest */

const pad = (n, w = 2) => String(n).padStart(w, '0');
/** A local day as YYYY-MM-DD. */
const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** Local midnight of the day `ms` is in, moved by `days`. */
const midnight = (ms, days = 0) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime(); };
/** Days between two local midnights, whole even across a daylight saving change. */
const daysBetween = (a, b) => Math.round((b - a) / 86_400_000);

/** The ISO week a local time is in, as YYYY-Www: the week's Thursday tells its year. */
function weekOf(ms) {
  const monday = midnight(ms, -((new Date(ms).getDay() + 6) % 7));
  const thursday = new Date(midnight(monday, 3));
  const year = thursday.getFullYear();
  return `${year}-W${pad(Math.floor(daysBetween(new Date(year, 0, 1).getTime(), thursday.getTime()) / 7) + 1)}`;
}

/** The buckets from `first` up to `until`, at least one: each [start, end), stepping by `days`. */
function buckets(first, until, days) {
  const out = [];
  for (let start = first; start < until || !out.length; start = midnight(start, days)) out.push({ start, end: midnight(start, days) });
  return out;
}

/** How much of [from, to) falls in [start, end). */
const overlap = (from, to, start, end) => Math.max(0, Math.min(to, end) - Math.max(from, start));

/** The time some spans cover, oldest first, with those that overlap or touch merged into one. */
function union(spans) {
  /** @type {number[][]} */
  const out = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/**
 * The last `days` days, today included, from local midnight up to now.
 * @param {number} days
 * @param {number} now in ms
 * @returns {{ since: number, until: number }}
 */
export const lastDays = (days, now) => ({ since: midnight(now, 1 - days), until: now });

/** The median of some numbers, null when there are none. */
function median(xs) {
  const s = [...xs].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  if (!s.length) return null;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * The cockpit's Stats over [since, until).
 * @param {{ prs: PullRequest[], comments: { author: string, body: string, at: string, on: number }[], runs: Run[],
 *   waits: { issue: number, from: number, to: number | null }[], cfg: Pick<import('./settings.mjs').Config, 'repo' | 'owner'>, since: number, until: number, now: number }} input
 *   `runs` are every issue's runs (runsOf); `waits` are the needs-human spans (waitsOf) of every item, with the item, and
 *   only those of this factory's items count; times in ms
 * @returns {{
 *   totals: { pullRequests: number, merged: number, stops: number, costUsd: number, medianToPrMs: number | null },
 *   pullRequestsByDay: { day: string, merged: number, open: number, draft: number, closedUnmerged: number }[],
 *   stopsByCause: { label: string, count: number }[],
 *   costByDay: { day: string, costUsd: number }[],
 *   rework: { issues: number, reworked: number },
 *   timeByWeek: { week: string, machineMs: number, waitingMs: number, waitingItems: number }[],
 * }} medianToPrMs is from the start of the run that opened each pull request to its opening; null when there is none.
 *   machineMs is the time in the week with at least one run going, waitingMs with at least one item waiting, so
 *   neither is more than the week; waitingItems is how many items waited in it
 */
export function statsOf({ prs, comments, runs, waits, cfg, since, until, now }) {
  return statsOfAll([{ target: '', prs, comments, runs, waits, cfg }], { since, until, now });
}

/**
 * The cockpit's Stats over [since, until) of several targets, worked out together: counts add up, but the median time
 * to a pull request is the median of them all, and covered time counts an hour with runs or waits in two targets once.
 * Issues are told apart by target and number, so #7 in two targets is two issues.
 * @param {{ target: string, prs: PullRequest[], comments: { author: string, body: string, at: string, on: number }[], runs: Run[],
 *   waits: { issue: number, from: number, to: number | null }[], cfg: Pick<import('./settings.mjs').Config, 'repo' | 'owner'> }[]} parts
 *   each target's lists, as statsOf takes them
 * @param {{ since: number, until: number, now: number }} period times in ms
 * @returns {ReturnType<typeof statsOf>}
 */
export function statsOfAll(parts, { since, until, now }) {
  const within = (ms) => ms >= since && ms < until;
  const cost = (list) => addUp(list.map((s) => s.usage)).costUsd ?? 0;
  const days = buckets(midnight(since), until, 1);
  const weeks = buckets(midnight(since, -((new Date(since).getDay() + 6) % 7)), until, 7);
  const clip = ([from, to]) => [Math.max(from, since), Math.min(to, until)];
  const spans = (list, start, end) => list.reduce((sum, [from, to]) => sum + overlap(from, to, start, end), 0);

  const each = parts.map(({ target, prs, comments, runs, waits, cfg }) => {
    const key = (n) => `${target}#${n}`;
    const inPeriod = prs.filter((p) => within(Date.parse(p.at)));
    const said = comments.filter((c) => within(Date.parse(c.at)));
    // From the start of the latest run on the issue before the pull request was opened.
    const toPr = factoryPulls(inPeriod, cfg).flatMap((p) => {
      const opened = Date.parse(p.at), issue = issueOfBranch(p.ref);
      const starts = runs.filter((r) => r.issue === issue && r.startedAt <= opened).map((r) => r.startedAt);
      return starts.length ? [opened - Math.max(...starts)] : [];
    });
    // The issue a comment is about: the issue itself, or the issue of the factory pull request it is on.
    const issueOf = (on) => issueOfBranch(prs.find((p) => p.number === on)?.ref ?? '') ?? on;
    const run = runs.filter((r) => within(r.startedAt));
    const issues = [...new Set(run.map((r) => r.issue))];
    const reworkedOn = new Set(thread(said, cfg).factory.filter((c) => isRework(c.body)).map((c) => issueOf(c.on)));
    const reworked = issues.filter((n) => reworkedOn.has(n)
      || run.filter((r) => r.issue === n && (r.stage === 'implement' || r.stage === 'review')).length > 1);
    // Only this factory's items: another factory on the same repo labels its own needs-human. Its items are the issues it
    // ran, the items its bot commented on (a stop before any run), and the pull requests its bot opened.
    const mine = new Set([...runs.map((r) => r.issue), ...thread(comments, cfg).factory.map((c) => c.on),
      ...factoryPulls(prs, cfg).map((p) => p.number)]);
    return {
      cfg, inPeriod, toPr, stops: groupStops(said, cfg), issues: issues.length, reworked: reworked.length,
      sessions: runs.flatMap((r) => r.sessions).filter((s) => within(s.at)),
      runSpans: runs.map((r) => clip([r.startedAt, r.endedAt])),
      waiting: waits.filter((w) => mine.has(w.issue)).map((w) => ({ issue: key(w.issue), span: clip([w.from, w.to ?? now]) })),
    };
  });

  const sum = (f) => each.reduce((n, e) => n + f(e), 0);
  const counted = (prsOf) => {
    const c = each.map((e) => countPullRequests(prsOf(e), e.cfg));
    const add = (k) => c.reduce((n, x) => n + x[k], 0);
    return { opened: add('opened'), merged: add('merged'), closedUnmerged: add('closedUnmerged'), open: add('open') };
  };
  const total = counted((e) => e.inPeriod);
  /** @type {Map<string, number>} */
  const byCause = new Map();
  for (const [label, count] of each.flatMap((e) => e.stops)) byCause.set(label, (byCause.get(label) ?? 0) + count);
  const stops = [...byCause].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const sessions = each.flatMap((e) => e.sessions);

  const pullRequestsByDay = days.map(({ start, end }) => {
    const that = (e) => e.inPeriod.filter((p) => Date.parse(p.at) >= start && Date.parse(p.at) < end);
    const c = counted(that), drafts = counted((e) => that(e).filter((p) => p.draft)).open;
    return { day: dayOf(start), merged: c.merged, open: c.open - drafts, draft: drafts, closedUnmerged: c.closedUnmerged };
  });

  // Covered time, not a sum: an hour with three runs going, or ten items waiting, counts as one hour.
  const machine = union(each.flatMap((e) => e.runSpans));
  const waiting = each.flatMap((e) => e.waiting);
  const waitingIn = (start, end) => waiting.filter(({ span: [from, to] }) => overlap(from, to, start, end) > 0);

  return {
    totals: { pullRequests: total.opened, merged: total.merged, stops: stops.reduce((n, [, k]) => n + k, 0), costUsd: cost(sessions),
      medianToPrMs: median(each.flatMap((e) => e.toPr)) },
    pullRequestsByDay,
    stopsByCause: stops.map(([label, count]) => ({ label, count })),
    costByDay: days.map(({ start, end }) => ({ day: dayOf(start), costUsd: cost(sessions.filter((s) => s.at >= start && s.at < end)) })),
    rework: { issues: sum((e) => e.issues), reworked: sum((e) => e.reworked) },
    timeByWeek: weeks.map(({ start, end }) => {
      const those = waitingIn(start, end);
      return { week: weekOf(start), machineMs: spans(machine, start, end),
        waitingMs: spans(union(those.map((w) => w.span)), start, end), waitingItems: new Set(those.map((w) => w.issue)).size };
    }),
  };
}
