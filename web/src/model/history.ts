// What the History pages show of past runs: the search and filters, the totals, the outcome, the timeline and the lanes.
import type { HistoryIssue, HistoryItem } from '../types';
import { AUTO_MERGE_RESULTS } from '../../../lib/log-lines.mjs';
import { duration, money, tokens } from './format';

type Outcome = HistoryItem['outcome'];
type IssueRun = HistoryIssue['runs'][number];

/** The stages and outcome kinds the filters offer, as the server names them. */
export const STAGES = ['explore', 'implement', 'review', 'merge'] as const;
export const OUTCOMES = ['pull request', 'stopped', 'write-up', 'pushed', 'usage limit', 'unknown'] as const;

/** The mark each outcome kind is drawn with, in the table and the outcome filter. */
export const OUTCOME_MARKS: Record<(typeof OUTCOMES)[number], string> = { 'pull request': '✔', stopped: '⏸', 'write-up': '✔', pushed: '✔', 'usage limit': '⏳', unknown: '?' };

/** The History list's search text and filters; `all` keeps every stage or outcome. */
export interface HistoryFilter { q: string; stage: string; outcome: string }

/**
 * The runs that match the search and both filters, in the order given.
 * @param runs the runs
 * @param filter the search finds an issue's number (with or without `#`) or part of its title, in any case
 * @returns the runs that match
 */
export function filterRuns<T extends HistoryItem>(runs: T[], filter: HistoryFilter): T[] {
  const q = filter.q.trim().toLowerCase().replace(/^#/, '');
  return runs.filter((r) => (filter.stage === 'all' || r.stage === filter.stage)
    && (filter.outcome === 'all' || r.outcome.kind === filter.outcome)
    && (!q || String(r.issue).includes(q) || (r.title ?? '').toLowerCase().includes(q)));
}

/**
 * The cost and the machine time of the runs, from each run's start to its end.
 * @param runs the runs
 * @returns the cost in dollars and the time in seconds
 */
export function totals(runs: HistoryItem[]): { costUsd: number; seconds: number } {
  return runs.reduce((a, r) => ({ costUsd: a.costUsd + (r.usage.costUsd ?? 0), seconds: a.seconds + (r.endedAt - r.startedAt) / 1000 }), { costUsd: 0, seconds: 0 });
}

/**
 * How an outcome is drawn: its mark, its words, its colour class, and a note: a pull request's number, a stop's label.
 * @param outcome what the run ended in
 * @returns the parts to show; `note` is empty when there is none
 */
export function outcomeShown(outcome: Outcome): { mark: string; label: string; tone: string; note: string } {
  const mark = OUTCOME_MARKS[outcome.kind];
  switch (outcome.kind) {
    case 'pull request': return { mark, label: 'pull request', tone: 'oc-done', note: `#${/(\d+)$/.exec(outcome.url)?.[1] ?? ''}` };
    case 'stopped': return { mark, label: 'stopped', tone: 'oc-wait', note: outcome.label };
    case 'write-up': return { mark, label: 'write-up', tone: 'oc-done', note: '' };
    case 'pushed': return { mark, label: 'pushed', tone: 'oc-done', note: '' };
    case 'usage limit': return { mark, label: 'usage limit', tone: 'oc-wait', note: '' };
    default: return { mark: OUTCOME_MARKS.unknown, label: 'unknown', tone: 'oc-unknown', note: '' };
  }
}

/**
 * What became of auto-merge, from the run's auto-merge step (lib/stages.mjs).
 * @param run the run
 * @returns the line for the outcome card, `failed` when the merge call failed; null for a run without the step's result
 */
export function autoMergeShown(run: IssueRun): { text: string; failed: boolean } | null {
  const step = run.steps.find((s) => s.step === 'auto-merge');
  const result = step?.result;
  if (!result) return null;
  const failed = step.ok === false;
  if (result === AUTO_MERGE_RESULTS.handed) return { text: `${OUTCOME_MARKS['pull request']} ${result}`, failed };
  if (result === AUTO_MERGE_RESULTS.off) return { text: `auto-merge ${result}`, failed };
  return { text: result, failed };
}

/**
 * The run of an issue that `?run=` names, else its newest.
 * @param runs the issue's runs, oldest first
 * @param index the `run` query value; missing or unknown means the newest
 * @returns undefined when the issue has no runs
 */
export function shownRun(runs: IssueRun[], index: string | undefined): IssueRun | undefined {
  return runs.find((r) => String(r.index) === index) ?? runs.at(-1);
}

/**
 * How long the owner was waited for in a run, an open wait up to `now`.
 * @param run the run
 * @param now in epoch milliseconds
 * @returns milliseconds; 0 without waits
 */
export function waitedMs(run: IssueRun, now: number): number {
  return run.waits.reduce((a, w) => a + Math.max(0, (w.to ?? now) - w.from), 0);
}

/**
 * One row of a run's timeline: a session, a factory step, or a wait for the owner. `ms` is how long it took;
 * `title` is the hover text of its name, empty when there is none;
 * `decisions` is what a session decided (decisionsOf), empty for other rows.
 */
export interface TimelineRow {
  kind: 'agent' | 'factory' | 'wait'; name: string; title: string; at: number; ms: number; failed: boolean; detail: string; note: string;
  decisions: { key: string; text: string }[];
}

type Step = IssueRun['steps'][number];
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const CHECKS = "Runs the target's checks on the branch before the push.";

// The factory's steps by their steps.jsonl name (lib/run.mjs, lib/stages.mjs): the words shown, the hover, the detail line.
// Mapped here, not in steps.jsonl, so runs already on disk read the same. A step written before the counts has no detail.
const STEPS: Record<string, { name: string; title: (s: Step) => string; detail?: (s: Step) => string }> = {
  setup: { name: 'setup', title: () => "Runs the target's setup commands in the worktree, before the agent starts." },
  checks: {
    name: 'checks',
    title: (s) => [CHECKS, ...(s.commands ?? []), ...(s.heldOut ? [`+ ${plural(s.heldOut, 'held-out check')}`] : [])].join('\n'),
    detail: (s) => (s.commands ? [plural(s.commands.length + (s.heldOut ?? 0), 'check'), ...(s.failed ? [`failed: ${s.failed}`] : [])].join(' · ') : ''),
  },
  testFiles: {
    name: 'tests on the base',
    title: () => "Runs the branch's new and changed test files on the base branch's code, one file at a time. "
      + 'A test that passes there does not show the change works.',
    detail: (s) => (s.files === undefined ? ''
      : [plural(s.files, 'test file'), `${s.passed ?? 0} pass on the base`, ...(s.timedOut ? [`${s.timedOut} timed out`] : [])].join(' · ')),
  },
  'check slot': { name: 'waiting for a check slot', title: () => 'Waited for a free check slot: only maxParallelChecks check runs go at a time.' },
  'auto-merge': { name: 'auto-merge', title: () => "Whether the pull request was handed to GitHub's auto-merge, and why not." },
};

// The hover of an agent session, by its session name (prompts/<name>.md).
const SESSIONS: Record<string, string> = {
  gate: 'Read the issue and the code, and judged whether it can be built as written. Changes no file.',
  implement: 'Built the issue on the branch, test-first, and committed.',
  review: "Reviewed the branch's diff against the base. Changes no file.",
  fix: 'Fixed what the review or a failed check found.',
  rework: "Changed the branch to answer the owner's review comments on the pull request.",
  merge: 'Resolved the conflicts of merging the base branch into this branch.',
  explore: 'Investigated the issue and wrote up what it found. Changes no file.',
};

const stepRow = (s: Step) => {
  const known = Object.hasOwn(STEPS, s.step) ? STEPS[s.step] : undefined;
  return { name: known?.name ?? s.step, title: known?.title(s) ?? '', detail: s.result ?? known?.detail?.(s) ?? '' };
};

const sessionDetail = (u: IssueRun['sessions'][number]['usage']): string => {
  if (!u) return '';
  const tin = u.tokensIn ?? 0;
  const cached = tin ? Math.round(((u.cachedIn ?? 0) / tin) * 100) : 0;
  return `${u.turns ?? 0} turns · ${duration((u.durationMs ?? 0) / 1000)} · ${tokens(tin)} in (${cached}% cached) · ${tokens(u.tokensOut ?? 0)} out · ${money(u.costUsd ?? 0)}`;
};

/**
 * A run's sessions, steps and waits, in time order; a step and a session at the same time keep the step first.
 * @param run the run
 * @param now in epoch milliseconds: the end of a wait still open
 * @returns the rows
 */
export function timelineOf(run: IssueRun, now = Date.now()): TimelineRow[] {
  const rows: TimelineRow[] = [
    ...run.steps.map((s) => ({ kind: 'factory' as const, ...stepRow(s), at: Date.parse(s.start), ms: Number(s.ms) || 0, failed: s.ok === false, note: '', decisions: [] })),
    ...run.sessions.map((s) => ({ kind: 'agent' as const, name: s.name, title: Object.hasOwn(SESSIONS, s.name) ? SESSIONS[s.name] : '', at: s.at, ms: s.usage?.durationMs ?? 0, failed: false,
      detail: sessionDetail(s.usage), note: s.confidence === null ? '' : `confidence ${s.confidence}`, decisions: decisionsOf(s.output ?? null) })),
    ...run.waits.map((w) => ({ kind: 'wait' as const, name: 'waited for you', title: '', at: w.from, ms: Math.max(0, (w.to ?? now) - w.from), failed: false,
      detail: w.to === null ? 'still waiting' : '', note: '', decisions: [] })),
  ];
  const order = { factory: 0, agent: 1, wait: 2 };
  return rows.filter((r) => Number.isFinite(r.at)).sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind]);
}

/**
 * A block in a lane: where it starts and how wide it is, in % of the run's time, its colour class, its words, and its
 * hover. A block for one step, session or wait has that one's words, and its hover is the words, then the step's or
 * session's hover text when it has one. A block joined from several that are too close to tell apart has the words
 * "N steps", "N sessions" or "N waits", and its hover is every member's hover, one per line.
 */
interface LaneBlock { left: number; width: number; tone: 'b-done' | 'b-hatch' | 'b-fail'; text: string; title: string }
export interface Lane { name: 'agent' | 'you' | 'factory'; blocks: LaneBlock[] }

/**
 * "Who spent the time": a lane each for the agent's sessions, the factory's steps and the owner's waits, everything
 * to scale, waits and gaps included. The axis runs from the run's start to the later of its end and its last wait's end.
 * Blocks in a lane that overlap or are less than 2% of the axis apart would be drawn on top of each other, as a block
 * is never narrower than its CSS min-width: they become one block, failed when any of them failed.
 * @param run the run
 * @param now in epoch milliseconds: the end of a wait still open
 * @returns the lanes; the one for you only when the run has waits
 */
export function lanesOf(run: IssueRun, now: number): Lane[] {
  const start = run.startedAt;
  const end = Math.max(run.endedAt, ...run.waits.map((w) => w.to ?? now));
  const span = end - start || 1;
  const block = (from: number, to: number, tone: LaneBlock['tone'], text: string, hover: string): LaneBlock => {
    const a = Math.min(Math.max(from, start), end), b = Math.min(Math.max(to, a), end);
    return { left: ((a - start) / span) * 100, width: ((b - a) / span) * 100, tone, text, title: hover ? `${text}\n${hover}` : text };
  };
  const rows = timelineOf(run, now);
  const nouns = { agent: 'sessions', factory: 'steps', wait: 'waits' };
  // Blocks closer than this share of the axis would be drawn on top of each other: they become one. A block is at
  // least .3rem (about 4.8px) wide in HistoryRun.vue, and the narrowest lane is about 270px, so 4.8 / 270 ≈ 1.8%.
  const NEAR = 2;
  const join = (kind: TimelineRow['kind'], blocks: LaneBlock[]): LaneBlock[] => blocks.reduce<LaneBlock[][]>((groups, b) => {
    const last = groups.at(-1);
    // The gap counts from the group's furthest end, so a block inside a long one joins it.
    if (last && b.left - Math.max(...last.map((x) => x.left + x.width)) < NEAR) last.push(b);
    else groups.push([b]);
    return groups;
  }, []).map((g) => {
    if (g.length === 1) return g[0];
    const left = g[0].left, end = Math.max(...g.map((b) => b.left + b.width));
    return { left, width: end - left, tone: g.some((b) => b.tone === 'b-fail') ? 'b-fail' : g[0].tone,
      text: `${g.length} ${nouns[kind]}`, title: g.map((b) => b.title).join('\n') };
  });
  const lane = (kind: TimelineRow['kind']) => join(kind, rows.filter((r) => r.kind === kind)
    .map((r) => block(r.at, r.at + r.ms, kind === 'wait' ? 'b-hatch' : r.failed ? 'b-fail' : 'b-done', kind === 'wait' ? duration(r.ms / 1000) : r.name, r.title)));
  return [
    { name: 'agent' as const, blocks: lane('agent') },
    { name: 'factory' as const, blocks: lane('factory') },
    ...(run.waits.length ? [{ name: 'you' as const, blocks: lane('wait') }] : []),
  ];
}

/**
 * What the outcome card says of the comment that told a run's outcome: for a stop, the reason's first paragraph and
 * the whole reason, as the server split them; for a write-up, a push or a usage-limit wait, the whole comment as details.
 * @param outcome what the run ended in
 * @param text the comment that told it; null when none did
 * @param reason the run's `detail` and `more`, which the server sets for a stop only
 * @returns the line to show and the details; empty and null when there is nothing to add (a pull request links itself)
 */
export function outcomeText(outcome: Outcome, text: string | null,
  reason: { detail: string | null; more: string | null } = { detail: null, more: null }): { detail: string; more: string | null } {
  if (text === null || outcome.kind === 'pull request' || outcome.kind === 'unknown') return { detail: '', more: null };
  if (outcome.kind === 'stopped') return { detail: reason.detail ?? '', more: reason.more };
  return { detail: '', more: text };
}

// A value inside a decision, on one line.
const inline = (v: unknown): string => {
  if (v === null || v === undefined) return 'none';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) return v.map(inline).join(', ');
  if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${k} ${inline(x)}`).join(' · ');
  return String(v);
};

// A list item's words: an object's keys and values, or the item itself.
const item = (v: unknown): string => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.entries(v).map(([k, x]) => `${k.replace(/_/g, ' ')}: ${inline(x)}`).join(' · ')
  : inline(v));

/**
 * What a session decided, from its structured output: each key in words, a list as a markdown list, an empty one as
 * `none`. The confidence is left out: the timeline row shows it; so is the explore write-up: the outcome's Details shows it.
 * @param output the session's structured output; null when it has none
 * @returns one entry per key, in the output's order; `text` is markdown
 */
export function decisionsOf(output: Record<string, unknown> | null): { key: string; text: string }[] {
  return Object.entries(output ?? {}).filter(([k]) => k !== 'confidence' && k !== 'writeup').map(([k, v]) => ({
    key: k.replace(/_/g, ' '),
    text: Array.isArray(v) ? (v.length ? v.map((x) => `- ${item(x)}`).join('\n') : 'none') : inline(v),
  }));
}
