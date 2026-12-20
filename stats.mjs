#!/usr/bin/env node
// How the factory is doing: node stats.mjs [<target> | --current] [--since YYYY-MM-DD]; no target means all of them.
// Read only: it changes nothing on GitHub.
import { dirname, join, resolve } from 'node:path';
import { styleText } from 'node:util';
import { fileURLToPath } from 'node:url';
import { issueOfBranch } from './lib/names.mjs';
import { addUp, count } from './lib/usage.mjs';
import { readSessions } from './lib/sessions.mjs';
import { forEachTarget } from './lib/settings.mjs';
import { run } from './lib/exec.mjs';
import { thread, autoMergedPull, isCountedStop, isRework, stopLabel } from './lib/thread.mjs';
import { after, countPullRequests, groupStops, factoryPulls } from './lib/counts.mjs';
import { same } from './lib/text.mjs';
import * as prBody from './lib/pr-body.mjs';
import { paint } from './lib/look.mjs';

/** @typedef {{ author: string, body: string, at: string, on: number }} OnComment `on`: the issue or pull request number */

// Every section starts with its name at the left edge; a one-line section has its text after the name, in one column.
const heading = (name) => name.padEnd(16);
const under = heading('');

// The owner's Auto-merge comments, and how many of those pull requests a merged revert undid.
// `prs` carry titles: GitHub's revert button opens a pull request titled Revert "<title>". Pure.
const handedOver = (comments, cfg, since) => thread(comments, cfg).factory.filter((c) => after(c.at, since)).map((c) => autoMergedPull(c.body)).filter((n) => n !== null);
export function countAutoMerges(comments, prs, cfg, since = null) {
  const handed = handedOver(comments, cfg, since);
  const reverts = new Set(prs.filter((p) => p.merged && same(p.repo, cfg.repo)).map((p) => p.title));
  const reverted = new Set(handed.filter((n) => {
    const title = prs.find((p) => p.number === n)?.title;
    return title !== undefined && reverts.has(`Revert "${title}"`);
  }));
  return { autoMerged: handed.length, reverted: reverted.size };
}

// A second line of the pull requests section.
export const formatAutoMerges = (a) => `${under}auto-merged ${a.autoMerged} · reverted ${a.reverted}`;

/**
 * How many reworks and stops the owner had to answer on each merged factory pull request or its issue,
 * whenever they were made, and the median wait from opened to merged. Pure.
 * @param {{ number: number, ref: string, repo: string, at: string, mergedAt: string }[]} merged
 * @param {OnComment[]} comments
 * @param {{ owner: string, bot?: string | null, repo?: string }} cfg
 * @param {string | null} [since] YYYY-MM-DD; only pull requests opened from then count
 */
export function countReviewLoad(merged, comments, cfg, since = null) {
  const ours = factoryPulls(merged, cfg).filter((p) => after(p.at, since));
  // Each comment counts once, even when two merged pull requests come from the same issue.
  const steps = thread(comments, cfg).factory.filter((c) => (isRework(c.body) || isCountedStop(c.body))
    && ours.some((p) => c.on === p.number || c.on === issueOfBranch(p.ref))).length;
  const waits = ours.map((p) => Date.parse(p.mergedAt) - Date.parse(p.at)).sort((a, b) => a - b);
  const mid = Math.floor(waits.length / 2);
  const medianMs = !waits.length ? null : waits.length % 2 ? waits[mid] : (waits[mid - 1] + waits[mid]) / 2;
  return { merged: ours.length, steps, medianMs };
}

// Whole minutes under an hour, otherwise whole hours.
const wait = (ms) => (ms < 3600000 ? `${Math.floor(ms / 60000)}m` : `${Math.floor(ms / 3600000)}h`);
export const formatReviewLoad = (l) => `${heading('review')}${l.merged ? (l.steps / l.merged).toFixed(1) : '-'} reworks or stops per merged PR`
  + ` · median ${l.medianMs === null ? '-' : wait(l.medianMs)} to merge`;

// Closed factory pull requests ({ number, ref, repo, state, merged, at }) by the gate confidence in
// their footer (bodies: { number, body }), and the owner's "not clear enough" stops. A rework is a
// Rework comment of the owner's on the pull request or its issue (comments with the number they are on). Pure.
const GATE_GROUPS = ['70–79', '80–89', '90+', 'other'];
// The confidence is read from the footer by lib/pr-body.mjs, which writes it.
const gateGroup = (body) => {
  const n = prBody.parse(body).gateConfidence ?? -1;
  return n >= 90 ? '90+' : n >= 80 ? '80–89' : n >= 70 ? '70–79' : 'other';
};
/**
 * This factory's closed pull requests by gate confidence and outcome, and the "not clear enough" stops.
 * @param {{ number: number, ref: string, repo: string, state: string, merged: boolean, at: string, author?: string }[]} prs
 * @param {{ number: number, body: string }[]} bodies
 * @param {OnComment[]} commentsOn
 * @param {OnComment[]} comments
 * @param {{ owner: string, bot?: string | null, repo?: string }} cfg
 * @param {string | null} [since] YYYY-MM-DD; only pull requests opened, and stops made, from then count
 */
export function countGate(prs, bodies, commentsOn, comments, cfg, since = null) {
  const groups = new Map(GATE_GROUPS.map((g) => [g, [0, 0, 0]]));
  const reworks = thread(commentsOn, cfg).factory.filter((c) => isRework(c.body));
  const reworked = (p) => reworks.some((c) => c.on === p.number || c.on === issueOfBranch(p.ref));
  for (const p of factoryPulls(prs, cfg)) {
    if (!after(p.at, since) || p.state === 'open') continue;
    const row = groups.get(gateGroup(bodies.find((b) => b.number === p.number)?.body));
    row[!p.merged ? 2 : reworked(p) ? 1 : 0] += 1;
  }
  const stops = thread(comments, cfg).factory.filter((c) => isCountedStop(c.body) && after(c.at, since)
    && stopLabel(c.body) === 'not clear enough').length;
  return { groups: [...groups], stops };
}

// Each column is as wide as its name, plus two spaces between columns and two before the first.
const GATE_COLUMNS = ['confidence', 'clean', 'reworked', 'unmerged'];
const gateRow = (cells) => cells.map((cell, i) => String(cell).padStart(GATE_COLUMNS[i].length + 2)).join('');
export const formatGate = (g) => [
  'gate',
  gateRow(GATE_COLUMNS),
  ...g.groups.map(([label, counts]) => gateRow([label, ...counts])),
  `  not clear enough stops: ${g.stops}`,
  '  (clean: merged without rework · reworked: merged after rework · unmerged: closed unmerged)',
].join('\n');

// The stop labels live in lib/thread.mjs, which reads them; older callers import stopLabel from here.
export { stopLabel } from './lib/thread.mjs';

/**
 * The first line of the pull requests section: factory pull requests by outcome.
 * @param {{ opened: number, merged: number, closedUnmerged: number, open: number }} p
 * @returns {string}
 */
export const formatPullRequests = (p) => `${heading('pull requests')}${p.opened} opened · ${p.merged} merged · ${p.closedUnmerged} closed unmerged · ${p.open} open`;

/**
 * The stops section, most first; one line saying none when there are none.
 * @param {[string, number][]} stops [label, count] pairs from groupStops
 * @returns {string}
 */
export function formatStops(stops) {
  if (!stops.length) return `${heading('stops')}none`;
  return [
    'stops',
    ...stops.map(([label, n]) => `${String(n).padStart(6)}  ${label}`),
    '  (agent:needs-human comments, by first line of the reason)',
  ].join('\n');
}

// The stages in the order a run uses them; any other session name comes after, by name.
const STAGES = ['explore', 'gate', 'implement', 'review', 'fix', 'rework', 'merge'];
const stageRank = (s) => (STAGES.includes(s) ? STAGES.indexOf(s) : STAGES.length);

// Sessions ({ issue, stage, at, usage }) → what they used by stage, the top 3 issues by
// cost, early stops by reason, unreadable sessions and refused tool calls. Pure.
export function groupAgentUse(sessions, since = null) {
  const ours = sessions.filter((s) => !since || s.at >= Date.parse(since));
  const byStage = new Map();
  for (const s of ours) byStage.set(s.stage, [...(byStage.get(s.stage) ?? []), s]);
  const sum = (list) => ({ sessions: list.length, ...addUp(list.map((s) => s.usage)) });
  const stages = [...byStage]
    .sort(([a], [b]) => stageRank(a) - stageRank(b) || a.localeCompare(b))
    .map(([name, list]) => [name, sum(list)]);
  const costByIssue = new Map();
  for (const s of ours) if (s.usage?.costUsd !== undefined) costByIssue.set(s.issue, (costByIssue.get(s.issue) ?? 0) + s.usage.costUsd);
  const top = [...costByIssue].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 3);
  const early = new Map();
  for (const s of ours) {
    const reason = s.usage?.reason;
    if (reason !== undefined && reason !== 'completed') early.set(reason, (early.get(reason) ?? 0) + 1);
  }
  return {
    stages,
    total: sum(ours),
    top,
    early: [...early].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    unreadable: ours.filter((s) => s.usage === null).length,
    denials: ours.reduce((n, s) => n + (s.usage?.denials ?? 0), 0),
  };
}

const cached = (u) => (u.tokensIn > 0 && u.cachedIn !== undefined ? ` (${Math.round((100 * u.cachedIn) / u.tokensIn)}%)` : '');
const dollars = (x) => `$${x.toFixed(2)}`;
const row = (name, u) => `  ${name.padEnd(12)}${String(u.sessions).padStart(8)}${String(u.turns ?? '-').padStart(8)}`
  + `${(u.tokensIn === undefined ? '-' : count(u.tokensIn) + cached(u)).padStart(21)}${(u.tokensOut === undefined ? '-' : count(u.tokensOut)).padStart(9)}`
  + `${(u.costUsd === undefined ? '-' : dollars(u.costUsd)).padStart(9)}`;

// The "agent use" section. g is null when there is no log folder.
export function formatAgentUse(g, since = null) {
  if (!g || (!g.total.sessions && !since)) return `${heading('agent use')}no session logs yet`;
  if (!g.total.sessions) return `${heading('agent use')}no sessions since ${since}`;
  const early = [...g.early.map(([reason, n]) => `${n} ${reason}`), ...(g.unreadable ? [`${g.unreadable} unreadable (timed out or crashed)`] : [])];
  return [
    'agent use',
    `  ${'stage'.padEnd(12)}${'sessions'.padStart(8)}${'turns'.padStart(8)}${'tokens in (cached)'.padStart(21)}${'out'.padStart(9)}${'≈ cost'.padStart(9)}`,
    ...g.stages.map(([name, u]) => row(name, u)),
    row('total', g.total),
    ...(g.top.length ? [`  most used: ${g.top.map(([n, cost]) => `#${n} ≈ ${dollars(cost)}`).join(' · ')}`] : []),
    `  stopped early: ${early.join(' · ') || 'none'}`,
    `  tool calls refused: ${g.denials}`,
    '  (from session logs; ≈ cost is an estimate at API list price, not your bill)',
  ].join('\n');
}

export function agentUseSection(logs, since = null) {
  const sessions = readSessions(logs);
  return formatAgentUse(sessions && groupAgentUse(sessions, since), since);
}

/**
 * Colours the stats text for a stream: the text at the left edge up to two spaces (a heading) bold,
 * a line that is all in brackets (a note) dim. styleText drops colour when the stream is not a terminal or NO_COLOR is set.
 * @param {string} text
 * @param {NodeJS.WritableStream} stream
 * @returns {string}
 */
export function paintStats(text, stream) {
  return text.split('\n').map((line) => {
    if (/^\s*\(.*\)$/.test(line)) return paint(line, 'dim', stream);
    const [, head, rest = ''] = line.match(/^(\S.*?)( {2}.*)?$/) ?? [];
    return head ? styleText('bold', head, { stream }) + rest : line;
  }).join('\n');
}

// One target's stats as text, under the repo as its heading, one blank line between sections.
async function statsOf(cfg, gh, since, stream) {
  // One read of each list; the counts below filter them in memory.
  const [prs, comments] = await Promise.all([gh.listAllPullRequests(cfg, { author: true }), gh.listAllIssueComments(cfg)]);
  const merged = prs.filter((p) => p.merged === true);
  return paintStats([
    `${cfg.repo}${since ? ` since ${since}` : ''}`,
    `${formatPullRequests(countPullRequests(prs, cfg, since))}\n${formatAutoMerges(countAutoMerges(comments, prs, cfg, since))}`,
    formatReviewLoad(countReviewLoad(merged, comments, cfg, since)),
    formatGate(countGate(prs, prs, comments, comments, cfg, since)),
    formatStops(groupStops(comments, cfg, since)),
    agentUseSection(join(cfg.runDir, 'logs'), since),
  ].join('\n\n'), stream);
}

/**
 * Prints the stats of every target, one named target, or the current folder's target, one blank line
 * apart; a target that fails prints one line and the others still print.
 * @param {string[]} argv `[<target> | --current] [--since YYYY-MM-DD]`
 * @param {{ factoryRoot: string, gh: object, remote?: () => Promise<string>, log?: (line: string) => void, stream?: NodeJS.WritableStream }} deps `remote` gives the origin URL, for --current
 * @returns {Promise<boolean>} false if any target failed
 * @throws on a bad --since, an unknown target, --current outside a target, or no targets at all
 */
export async function runStats(argv, { factoryRoot, gh, remote = async () => '', log = console.log, stream = process.stdout }) {
  const args = [...argv];
  let since = null;
  const i = args.indexOf('--since');
  if (i >= 0) {
    since = args[i + 1];
    args.splice(i, 2);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since ?? '') || Number.isNaN(Date.parse(since))) throw new Error('--since needs a date: YYYY-MM-DD');
  }
  const { ok, report } = await forEachTarget(args, { factoryRoot, remote }, async (cfg) => ({ target: cfg.target, text: await statsOf(cfg, gh, since, stream) }));
  if (!report.length) throw new Error('no targets in targets/');
  for (const [n, r] of report.entries()) {
    if (n > 0) log('');
    log('error' in r ? `${r.target}: could not read stats: ${r.error}` : r.text);
  }
  return ok;
}

async function main(argv) {
  const gh = await import('./lib/github.mjs');
  // `npm run stats` starts in the factory folder; npm keeps the folder it was called from in INIT_CWD.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const remote = async () => (await run('git', ['remote', 'get-url', 'origin'], { cwd })).stdout.trim();
  const ok = await runStats(argv, { factoryRoot: dirname(fileURLToPath(import.meta.url)), gh, remote });
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`stats cannot run: ${e.message}`); process.exitCode = 1; });
}
