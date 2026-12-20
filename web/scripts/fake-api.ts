// The fake factory that `npm run shots` and `npm run e2e` run the built page against: the built page, any other path
// its index, and the cockpit's real routes (lib/cockpit-api.mjs), for one target, score-pad, over a fake GitHub kept in memory and log folders in a
// temp folder. With `repos` it serves three targets, as the prototype does: score-pad, job-search and issue-to-pr-factory,
// which a fatal error halted, and knows gin-rummy-vs-llm, paused. It records each request it gets. Writes change the fake GitHub (a retried item leaves the inbox) and the
// settings file in the temp folder, until it is closed.
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { config } from '../../config.mjs';
import { cockpitTargets, targetCockpit } from '../../lib/cockpit-api.mjs';
import { approveSetup, mergedByAutoMerge, pullRequest, reasons, rework, stopped } from '../../lib/comments.mjs';
import { logPath } from '../../lib/sessions.mjs';
import { type Config, DEFAULTS } from '../../lib/settings.mjs';
import { fence, list } from '../../lib/text.mjs';
import { WRITES } from '../../lib/web-auth.mjs';
import { match, readJson } from '../../lib/web-routes.mjs';
import { paths } from '../../lib/workspace.mjs';
import type { CockpitState, Run } from '../src/types';

// Two running runs (one in its second round after failed checks), one ended run and a warning, timed back from now.
// With `repos` the state names the served targets, #219 is job-search's, and the warning is score-pad's, as in the prototype.
function stateAt(now: number, repos = false): CockpitState {
  const ago = (s: number) => now - s * 1000;
  const run = (r: Partial<Run> & Pick<Run, 'issue' | 'stage' | 'title' | 'status' | 'startedAt'>): Run => ({
    target: TARGET_NAME, session: null, step: null, lastStepAt: null, endedAt: null, end: null, costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0,
    denials: 0, sessions: 0, steps: [], activity: [], ...r,
  });
  return {
    repo: repos ? `${SERVED.length} repos` : REPO, phase: 'running', poll: null, nextCheckAt: null,
    ...(repos
      ? { warnings: [SETUP_HOSTS_WARNING], targets: SERVED.map(({ target, repo }) => ({ target, repo })), warningTargets: [TARGET_NAME] }
      : { warnings: ['heldOutDir is not set: pull requests are never auto-merged.'] }),
    runs: [
      run({
        issue: 214, stage: 'implement', title: 'Keep the scores when the page reloads', status: 'running', startedAt: ago(1472),
        session: 'fix', step: '✏ src/storage.js', lastStepAt: ago(12), costUsd: 1.84, tokensIn: 412_000, cachedIn: 380_000, tokensOut: 18_400, sessions: 4,
        steps: [
          { name: 'setup', kind: 'factory', at: ago(1472), failed: false }, { name: 'gate', kind: 'agent', at: ago(1440), failed: false },
          { name: 'implement', kind: 'agent', at: ago(1380), failed: false }, { name: 'review', kind: 'agent', at: ago(700), failed: false },
          { name: 'brakes', kind: 'factory', at: ago(420), failed: false }, { name: 'checks', kind: 'factory', at: ago(418), failed: true },
          { name: 'fix', kind: 'agent', at: ago(233), failed: false },
        ],
        activity: [
          { session: 'factory', text: 'checks', at: ago(418) }, { session: 'fix', text: '🧠 thinking', at: ago(230) },
          { session: 'fix', text: '📖 test/storage.test.js', at: ago(200) }, { session: 'fix', text: '⚙ node --test test/storage.test.js', at: ago(120) },
          { session: 'fix', text: '✏ src/storage.js', at: ago(12) },
        ],
      }),
      run({
        ...(repos ? { target: JOB_SEARCH } : {}),
        issue: 219, stage: 'review', title: 'Show the dealer for each hand', status: 'running', startedAt: ago(310),
        session: 'rework', step: '📖 src/round.js', lastStepAt: ago(4), costUsd: 0.42, tokensIn: 96_000, cachedIn: 81_000, tokensOut: 3_100, sessions: 1,
        steps: [{ name: 'setup', kind: 'factory', at: ago(310), failed: false }, { name: 'rework', kind: 'agent', at: ago(290), failed: false }],
        activity: [{ session: 'rework', text: '🧠 thinking', at: ago(288) }, { session: 'rework', text: '📖 src/round.js', at: ago(4) }],
      }),
      run({
        issue: 207, stage: 'implement', title: 'Sort players by score', status: 'done', startedAt: ago(5400), endedAt: ago(3900),
        end: 'pull request #208', costUsd: 2.31, tokensIn: 530_000, cachedIn: 490_000, tokensOut: 21_000, sessions: 3,
        steps: [
          { name: 'setup', kind: 'factory', at: ago(5400), failed: false }, { name: 'gate', kind: 'agent', at: ago(5370), failed: false },
          { name: 'implement', kind: 'agent', at: ago(5300), failed: false }, { name: 'review', kind: 'agent', at: ago(4500), failed: false },
          { name: 'brakes', kind: 'factory', at: ago(4100), failed: false }, { name: 'checks', kind: 'factory', at: ago(4098), failed: false },
          { name: 'push', kind: 'factory', at: ago(3920), failed: false }, { name: 'pull request', kind: 'factory', at: ago(3910), failed: false },
        ],
      }),
    ],
  };
}

const REPO = 'dennis-brutski/score-pad';
/** The fake factory's one target: the page names it in every call about an item. */
const TARGET_NAME = 'score-pad';
const OWNER = 'dennis-brutski';
// The settings layers as readSettings reads them: the shared defaults, then local.mjs, then the target's file.
// No setting starts on the page: the e2e test expects only its own change to show 'page' and a reset button.
const LOCAL = { owner: OWNER, pollSec: 120, maxParallel: 3, maxBudgetUsd: 5, webHost: 'lan' };
const TARGET = {
  repo: REPO, baseBranch: 'main', setup: [['npm', ['ci']]], checks: [['npm', ['test']], ['npm', ['run', 'e2e']]],
  protectedFiles: ['playwright.config.js', 'package.json', 'package-lock.json'], testDirs: ['test/', 'e2e/'],
  setupHosts: ['registry.npmjs.org'], env: { E2E_PORT: '{port}', npm_config_cache: '{runDir}/npm-cache' },
};

// The targets the fake serves with `repos`, in the prototype's order: issue-to-pr-factory is halted, and gin-rummy-vs-llm,
// paused, is not served.
const JOB_SEARCH = 'job-search';
const SERVED = [
  { target: TARGET_NAME, repo: REPO },
  { target: JOB_SEARCH, repo: `${OWNER}/job-search` },
  { target: 'issue-to-pr-factory', repo: `${OWNER}/issue-to-pr-factory` },
];
const PAUSED = { target: 'gin-rummy-vs-llm', repo: `${OWNER}/gin-rummy-vs-llm` };
const HALTED = 'git fetch failed: could not resolve host github.com.';
const SETUP_HOSTS_WARNING = 'setupHosts is not set: setup has the full network';

export const SETUP_SHA = 'a1b2c3d'.padEnd(40, '0');
// The setup diff of #407: the scripts and the Playwright version in package.json, the lock file's versions.
const SETUP_DIFF = [
  'diff --git a/package.json b/package.json', '--- a/package.json', '+++ b/package.json',
  '@@ -6,7 +6,8 @@ scripts', '   "scripts": {', '     "test": "node --test",', '     "e2e": "playwright test",',
  '+    "postinstall": "playwright install chromium",', '     "lint": "eslint ."', '   },',
  '@@ -18,7 +19,7 @@ devDependencies', '   "devDependencies": {', '-    "@playwright/test": "^1.47.2",', '+    "@playwright/test": "^1.49.1",',
  '     "eslint": "^9.12.0"',
  'diff --git a/package-lock.json b/package-lock.json', '--- a/package-lock.json', '+++ b/package-lock.json',
  '@@ -1204,9 +1204,9 @@ node_modules/@playwright/test',
  ...Array.from({ length: 14 }, (_, i) => (i % 3 === 1
    ? [`-      "version": "1.47.${i}",`, `+      "version": "1.49.${i}",`]
    : ['       "resolved": "https://registry.npmjs.org/playwright-core/-/playwright-core-1.49.1.tgz",'])).flat(),
  '',
].join('\n');

type Gh = Parameters<typeof targetCockpit>[0]['gh'];
type Comment = { author: string; body: string; at: string; on: number };
type LabelEvent = Awaited<ReturnType<Gh['listLabelEvents']>>[number];
type PullRequest = Awaited<ReturnType<Gh['listAllPullRequests']>>[number];
/** An issue of the fake GitHub; its comments and needs-human events are kept apart, by number, as GitHub lists them. */
type Issue = {
  number: number; title: string; body: string; open: boolean; labels: string[];
  labelEvents: { label: string; actor: string; at: string }[]; blockedBy: { number: number; repo: string; open: boolean }[];
  pullRequests: { number: number; open: boolean }[]; priority: string | null; effort: string | null;
};
type GitHub = { issues: Issue[]; comments: Comment[]; events: LabelEvent[]; pulls: PullRequest[]; merges: Map<number, { mergedAt: string; mergedBy: string }> };

const DAY = 86_400_000;
/** The past issues of Stats: one for each of the last 90 days but a quiet one a week; `k` (0 to 4) varies the day. */
function pastDays(now: number) {
  return Array.from({ length: 90 }, (_, j) => j + 1).filter((i) => i % 7 !== 3)
    .map((i) => ({ i, n: 100 + i, k: (i * 7 + 3) % 5, day: now - i * DAY }));
}

const pullUrl = (n: number) => `https://github.com/${REPO}/pull/${n}`;

/**
 * The fake GitHub, timed back from `now`. What waits, as in the prototype: a not-clear stop, a failed check reworked
 * twice, a setup approval and a ready issue; the queue: #420 waits for a free slot, #423 waits for #420. History:
 * #207 stopped once, then its review opened #208; #198's pull request #199 was merged by auto-merge. Stats: a pull
 * request or two and a stop most days of the last 90, a quiet day every week.
 */
function gitHubAt(now: number, cfg: Config): GitHub {
  const iso = (ms: number) => new Date(ms).toISOString();
  const ago = (s: number) => iso(now - s * 1000);
  const { needsHuman, inProgress } = cfg.states;
  const issues: Issue[] = [];
  const comments: Comment[] = [];
  const events: LabelEvent[] = [];
  const issue = (n: number, title: string, over: Partial<Issue> = {}) => issues.push({
    number: n, title, body: '', open: true, labels: [], labelEvents: [], blockedBy: [], pullRequests: [], priority: null, effort: null, ...over,
  });
  const say = (on: number, at: string, body: string) => comments.push({ author: OWNER, body, at, on });
  // A stop: its comment, and needs-human added then.
  const park = (n: number, at: string, stage: string, reason: string) => {
    say(n, at, stopped(stage, reason, needsHuman));
    events.push({ issue: n, event: 'labeled', at });
  };
  const approved = (label: string, at: string) => ({ labels: [label], labelEvents: [{ label, actor: OWNER, at }] });
  // An issue approved for implement a day ago that stopped: it keeps its trigger, and needs-human is on.
  const waiting = () => ({ labels: [cfg.triggers.implement, needsHuman], labelEvents: [{ label: cfg.triggers.implement, actor: OWNER, at: ago(86_400) }] });

  // The inbox.
  issue(401, 'Support three players', { ...waiting(), body: 'Let up to four people keep score.' });
  park(401, ago(5 * 3600), 'gate', reasons.notClear(85, 70, [
    '- Does the third player get their own column, or do rounds rotate the dealer across three?',
    '- What happens to games saved with two players?',
  ].join('\n'), '- The title says three players, the body says "up to four".', '', { clarity: 2, size: 3, checkable: 1 }));
  issue(398, 'Keep scores after reload', waiting());
  say(398, ago(8 * 3600), rework('Saved the scores in localStorage.'));
  say(398, ago(6 * 3600), rework('Read the saved scores back on load.'));
  park(398, ago(3 * 3600), 'implement', reasons.checkFailed('npm run e2e', [
    '✖ scores survive a reload (412 ms)', '  expected "Ann 12" but got ""',
    '✖ clearing the game removes saved scores (380 ms)', '  localStorage key "score-pad" still present',
  ].join('\n')));
  // lib/verify.mjs's park text for a branch that changes protected files before setup.
  issue(407, 'Bump Playwright', waiting());
  park(407, ago(6 * 3600), 'implement', 'The branch changes protected files, so the factory did not run setup with network on it:\n'
    + `${list(['package.json', 'package-lock.json'])}\nReview them in \`${paths(cfg.runDir, 407).worktree}\`; to go ahead, merge or revert them, then remove the label.`
    + `\n\nOr, once you have read them and they are right, approve setup for the branch as it is now, at ${SETUP_SHA}, with this comment, then remove the label:\n\n${fence(approveSetup(SETUP_SHA))}`);
  issue(430, 'Dark mode', {
    priority: 'High', effort: 'Low',
    body: 'Follow the system setting, with a switch in the menu to force light or dark. Scores and the round table must stay readable in both.',
  });
  issue(420, 'Undo the last score entry', { priority: 'High', effort: 'Low', ...approved(cfg.triggers.implement, ago(2 * 3600)) });
  issue(423, 'Export a game as CSV', { blockedBy: [{ number: 420, repo: REPO, open: true }], ...approved(cfg.triggers.implement, ago(3600)) });
  // The runs on Live.
  issue(214, 'Keep the scores when the page reloads', approved(inProgress, ago(1472)));
  issue(219, 'Show the dealer for each hand', approved(inProgress, ago(310)));

  // History: #207's first run stopped not clear; the owner answered 50 minutes later, and its review opened #208.
  issue(207, 'Sort players by score', { pullRequests: [{ number: 208, open: true }] });
  park(207, ago(8400), 'implement', reasons.notClear(55, 70, '1. Sort high to low, or low to high?\n   a. High to low\n   b. Low to high',
    '', '- the sort order', { clarity: 1, size: 3, checkable: 2 }, true));
  say(207, ago(5500), '1a');
  events.push({ issue: 207, event: 'unlabeled', at: ago(5400) });
  say(207, ago(3910), pullRequest(pullUrl(208)));
  issue(198, 'Undo the last round', { open: false });
  say(198, ago(88_050), pullRequest(pullUrl(199)));
  say(199, ago(86_000), mergedByAutoMerge('9f8e7d6c5b', ago(86_000)));
  const pulls: PullRequest[] = [
    { number: 208, ref: 'factory/issue-207', repo: REPO, author: OWNER, state: 'open', merged: false, at: ago(3910), mergedAt: null, title: 'Sort players by score', body: '', draft: false },
    { number: 199, ref: 'factory/issue-198', repo: REPO, author: OWNER, state: 'closed', merged: true, at: ago(88_050), mergedAt: ago(86_000), title: 'Undo the last round', body: '', draft: false },
  ];

  // Stats: each day of the last 90 but a quiet one a week, one closed issue with its pull requests, and a stop most days.
  // Its pull requests: one to three merged, and by the day's pattern one more that is open, a draft or closed unmerged.
  const causes = [
    () => reasons.checkFailed('npm test', '✖ 1 test failed'), () => reasons.noChanges(),
    () => reasons.couldNotFinish('The tests need a browser.'), () => reasons.checkFailed('npm run e2e', '✖ 2 tests failed'),
    () => reasons.notClear(60, 70, '- Which file?'),
  ];
  for (const { i, n, k, day } of pastDays(now)) {
    issue(n, `Past issue ${n}`, { open: false });
    const kinds = [...Array<'merged'>(1 + (k % 3)).fill('merged'), ...({ 1: ['draft'], 2: ['closed'], 4: ['open'] } as const)[k] ?? []];
    kinds.forEach((kind, p) => {
      const merged = kind === 'merged';
      pulls.push({ number: 1000 + i * 10 + p, ref: `factory/issue-${n}`, repo: REPO, author: OWNER, state: kind === 'open' || kind === 'draft' ? 'open' : 'closed',
        merged, at: iso(day + p * 3_600_000), mergedAt: merged ? iso(day + (p + 2) * 3_600_000) : null, title: `Past issue ${n}`, body: '',
        draft: kind === 'draft' });
    });
    if (k === 0) say(n, iso(day - 2.5 * 3_600_000), rework('Fixed what the review asked.'));
    if (k !== 4) {
      park(n, iso(day - 2 * 3_600_000), 'implement', causes[i % causes.length]());
      events.push({ issue: n, event: 'unlabeled', at: iso(day + (2 + 5 * k) * 3_600_000) });
    }
  }
  return { issues, comments, events, pulls, merges: new Map([[199, { mergedAt: ago(86_000), mergedBy: OWNER }]]) };
}

/**
 * job-search's fake GitHub with `repos`, timed back from `now`: #219 runs, #411 stopped after a failed check, #425 is
 * queued, and #404's run opened pull request #405 a day ago.
 */
function jobSearchAt(now: number, cfg: Config): GitHub {
  const ago = (s: number) => new Date(now - s * 1000).toISOString();
  const { needsHuman, inProgress } = cfg.states;
  const issue = (number: number, title: string, labels: string[], at: string, open = true): Issue => ({
    number, title, body: '', open, labels, labelEvents: labels.map((label) => ({ label, actor: OWNER, at })), blockedBy: [], pullRequests: [],
    priority: null, effort: null,
  });
  return {
    issues: [
      issue(219, 'Show the dealer for each hand', [inProgress], ago(310)),
      issue(411, 'Rename players inline', [cfg.triggers.implement, needsHuman], ago(86_400)),
      issue(425, 'Filter jobs by city', [cfg.triggers.implement], ago(1800)),
      issue(404, 'Save searches', [], ago(90_000), false),
    ],
    comments: [
      { author: OWNER, body: stopped('implement', reasons.checkFailed('npm test', '✖ renames a player (35 ms)'), needsHuman), at: ago(4 * 3600), on: 411 },
      { author: OWNER, body: pullRequest(`https://github.com/${cfg.repo}/pull/405`), at: ago(89_000), on: 404 },
    ],
    events: [{ issue: 411, event: 'labeled', at: ago(4 * 3600) }],
    pulls: [{ number: 405, ref: 'factory/issue-404', repo: cfg.repo ?? null, author: OWNER, state: 'open', merged: false, at: ago(89_000), mergedAt: null,
      title: 'Save searches', body: '', draft: false }],
    merges: new Map(),
  };
}

/** issue-to-pr-factory's fake GitHub with `repos`: it halted, and nothing of it waits. */
const emptyGitHub = (): GitHub => ({ issues: [], comments: [], events: [], pulls: [], merges: new Map() });

/** job-search's log folder with `repos`: #404's one run, a day ago. */
function writeJobSearchLogs(logs: string, now: number) {
  const at = now - 90_000_000;
  const file = logPath(join(logs, 'issue-404'), 1, 'implement', at);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: 'result', num_turns: 8, duration_ms: 900_000, total_cost_usd: 1.3,
    usage: { input_tokens: 10_000, cache_read_input_tokens: 30_000, output_tokens: 2_000 } })}\n--- stderr ---\n`);
}

/**
 * The log folders of the History runs and the Stats days, under `logs`, as the factory writes them: one file per session with its result
 * line, and the factory's own steps in steps.jsonl. Timed back from `now`.
 */
function writeLogs(logs: string, now: number) {
  const ago = (s: number) => now - s * 1000;
  const put = (file: string, text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const session = (n: number, seq: number, name: string, at: number, ms: number, cost: number, more: Record<string, unknown> = {}) =>
    put(logPath(join(logs, `issue-${n}`), seq, name, at), `${JSON.stringify({
      type: 'result', num_turns: 6, duration_ms: ms, total_cost_usd: cost,
      usage: { input_tokens: 10_000, cache_read_input_tokens: 30_000, output_tokens: 2_000 }, ...more,
    })}\n--- stderr ---\n`);
  const steps = (n: number, ...list: Record<string, unknown>[]) =>
    put(join(logs, `issue-${n}`, 'steps.jsonl'), list.map((s) => `${JSON.stringify({ ok: true, ...s })}\n`).join(''));
  const step = (step: string, at: number, ms: number, more: Record<string, unknown> = {}) => ({ step, start: new Date(at).toISOString(), ms, ...more });

  session(207, 1, 'gate', ago(8970), 500_000, 0.6, { structured_output: {
    confidence: 55, difficulty: 'simple', files: ['src/players.ts'], missing: ['the sort order'], contradictions: [],
    scores: { clarity: 1, size: 3, checkable: 2 }, questions: [{ question: 'Sort high to low, or low to high?', options: ['High to low', 'Low to high'], recommended: 0 }],
  } });
  session(207, 1, 'rework', ago(5370), 1_200_000, 1.2, { permission_denials: [{ tool_name: 'Read', tool_input: { file_path: '/tmp/claude-1000/web.diff' } }] });
  session(207, 2, 'fix', ago(4000), 90_000, 0.6);
  steps(207, step('setup', ago(9000), 30_000, { stage: 'implement' }), step('setup', ago(5400), 30_000, { stage: 'review' }),
    step('checks', ago(4100), 180_000));
  session(198, 1, 'implement', ago(89_900), 1_500_000, 1.1);
  steps(198, step('setup', ago(90_000), 30_000, { stage: 'implement' }), step('auto-merge', ago(88_100), 1_000, { result: 'handed to auto-merge' }));
  // Each past issue of Stats: one implement session 3 hours before its first pull request, so cost and machine time
  // spread across the days; all start before #198's run, which stays the newest but #207's in History.
  for (const { n, k, day } of pastDays(now)) session(n, 1, 'implement', day - 3 * 3_600_000, (20 + 5 * k) * 60_000, 0.8 + 0.55 * k);
}

/** The fake GitHub's reads and writes, as lib/github.mjs answers them; a write changes what the next read gives. */
function fakeGh(hub: GitHub, cfg: Config) {
  const { issues, comments, events, pulls, merges } = hub;
  const factoryLabels = [...Object.values(cfg.triggers), ...Object.values(cfg.states)];
  const find = (n: number) => issues.find((i) => i.number === n);
  const on = (n: number) => comments.filter((c) => c.on === n);
  const relabel = (n: number, label: string, add: boolean) => {
    const item = find(n);
    if (!item) throw new Error(`gh api failed: Not Found (HTTP 404)`);
    const at = new Date().toISOString();
    item.labels = add ? [...new Set([...item.labels, label])] : item.labels.filter((l) => l !== label);
    if (add) item.labelEvents.push({ label, actor: OWNER, at });
    if (label === cfg.states.needsHuman) events.push({ issue: n, event: add ? 'labeled' : 'unlabeled', at });
  };
  return {
    listCandidates: async () => issues.filter((i) => i.open && i.labels.some((l) => factoryLabels.includes(l))).map((i) => ({
      number: i.number, kind: 'issue', title: i.title, body: i.body, author: OWNER, bodyEditedAt: null, labels: [...i.labels],
      labelEvents: i.labelEvents, renames: [], comments: on(i.number), blockedBy: i.blockedBy, headRef: null, headRepo: null,
      priority: i.priority, effort: i.effort, assignees: [OWNER],
    })),
    listOpenIssues: async () => issues.filter((i) => i.open).map((i) => ({
      number: i.number, title: i.title, url: `https://github.com/${cfg.repo}/issues/${i.number}`, body: i.body, labels: [...i.labels], blockedBy: i.blockedBy,
      subIssues: { total: 0, completed: 0 }, pullRequests: i.pullRequests, priority: i.priority, effort: i.effort,
      assignees: [OWNER],
    })),
    listAllIssueComments: async () => [...comments],
    listIssueTitles: async () => issues.map((i) => ({ number: i.number, title: i.title })),
    listIssueComments: async (_cfg, n) => on(n),
    listIssueLabelEvents: async (_cfg, n) => events.flatMap((e) => (e.issue === n && (e.event === 'labeled' || e.event === 'unlabeled')
      ? [{ issue: n, event: e.event, at: e.at }] : [])),
    issueTitle: async (_cfg, n) => {
      if (pulls.some((p) => p.number === n)) return null;
      const item = find(n);
      if (!item) throw new Error(`gh api failed: Not Found (HTTP 404)`);
      return item.title;
    },
    pullRequestMerge: async (_cfg, n) => merges.get(n) ?? { mergedAt: null, mergedBy: null },
    listAllPullRequests: async () => [...pulls],
    listLabelEvents: async () => [...events],
    repoName: async () => cfg.repo ?? REPO,
    comment: async (_cfg, n, body) => { comments.push({ author: OWNER, body, at: new Date().toISOString(), on: n }); },
    addLabel: async (_cfg, n, label) => relabel(n, label, true),
    removeLabel: async (_cfg, n, label) => relabel(n, label, false),
  } satisfies Gh;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

// lib/web.mjs's answer to a route that throws.
const FAILED = 'the cockpit hit an error; see the terminal';

/** A request the fake API got: `query` is the search part with its `?` ('' for none), `body` null when there was none. */
export type Got = { method: string; path: string; query: string; contentType: string | null; body: unknown };

/** A running fake API: its address, every request it got so far (oldest first), and how to stop it. */
export type FakeApi = { base: string; requests: Got[]; close(): Promise<void> };

/**
 * Starts the fake factory on a free port of 127.0.0.1, with its fake GitHub and its log folders in a new temp folder.
 * @param options `dist` is the built page; `history: 'hang'` leaves /api/history unanswered, so History stays loading;
 *   `history: 'throw'` makes its route throw, as a broken route would; `repos` serves three targets, one of them halted,
 *   and knows a paused one
 * @returns the running server; each one starts from the same data. `close` stops it and deletes its temp folder.
 */
export async function startFakeApi(options: { dist: string; history?: 'answer' | 'hang' | 'throw'; repos?: boolean }): Promise<FakeApi> {
  const { dist } = options;
  const requests: Got[] = [];
  const now = Date.now();
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-fake-'));
  const runDir = join(dir, 'runs', 'score-pad');
  writeLogs(join(runDir, 'logs'), now);
  const layers = { default: DEFAULTS, config, local: LOCAL, target: TARGET, page: {} };
  // config.mjs's empty setup and checks type them as lists of nothing, so the target's commands need the cast.
  const file = { ...DEFAULTS, ...config, ...LOCAL, ...TARGET, target: TARGET_NAME, runDir } as unknown as Config;
  const cfg = { ...file };
  const repos = options.repos ?? false;
  const state = () => stateAt(Date.now(), repos);
  // One target's routes, over its fake GitHub; its board stops the runs of the state that are its own and running.
  const served = (its: Config, hub: GitHub, runs: string, settings: { file: Config; layers: typeof layers }) => targetCockpit({
    cfg: its, gh: fakeGh(hub, its), log: () => {}, settings: { dir, ...settings },
    board: { stop: (issue) => state().runs.some((r) => r.issue === issue && r.status === 'running' && r.target === its.target) },
    ws: { paths: (n) => paths(runs, n), protectedDiff: async () => SETUP_DIFF },
    access: () => ({ url: 'http://127.0.0.1:7777/', lanUrl: null, lanLink: null, fingerprint: null }),
  });
  // Another target's settings: the same files as score-pad's, with its own name, repo and runs folder.
  const other = (target: string, repo: string) => {
    const its = { ...TARGET, repo };
    const otherLayers = { ...layers, target: its };
    const otherFile = { ...DEFAULTS, ...config, ...LOCAL, ...its, target, runDir: join(dir, 'runs', target) } as unknown as Config;
    return { cfg: { ...otherFile }, file: otherFile, layers: otherLayers };
  };
  // As factory.mjs builds them: each target's routes, behind the routes that name the target.
  const targets: Parameters<typeof cockpitTargets>[0]['targets'] = [{ cfg, layers, ...(repos ? { warnings: () => [SETUP_HOSTS_WARNING] } : {}), ...served(cfg, gitHubAt(now, cfg), runDir, { file, layers }) }];
  const others: Parameters<typeof cockpitTargets>[0]['others'] = [];
  if (repos) {
    const job = other(JOB_SEARCH, SERVED[1].repo);
    writeJobSearchLogs(join(job.cfg.runDir, 'logs'), now);
    targets.push({ cfg: job.cfg, layers: job.layers, ...served(job.cfg, jobSearchAt(now, job.cfg), job.cfg.runDir, job) });
    const halted = other(SERVED[2].target, SERVED[2].repo);
    targets.push({ cfg: halted.cfg, layers: halted.layers, state: () => ({ state: 'halted', error: HALTED }),
      ...served(halted.cfg, emptyGitHub(), halted.cfg.runDir, halted) });
    const paused = other(PAUSED.target, PAUSED.repo);
    others.push({ target: PAUSED.target, paused: true, settings: { ...paused, warnings: [] }, error: null });
  }
  const routes = cockpitTargets({ targets, others });
  if (options.history === 'hang') routes['GET /api/history'] = () => new Promise(() => {});
  if (options.history === 'throw') routes['GET /api/history'] = async () => { throw new Error('the history broke'); };

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const method = req.method ?? 'GET';
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    const contentType = req.headers['content-type'] ?? null;
    requests.push({ method, path: url.pathname, query: url.search, contentType, body });

    // As the factory's server does (lib/web.mjs): a write that is not JSON is refused, and an empty body reads as {}.
    const send = (status: number, answer: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(answer));
    };
    const route = match(method, url.pathname, routes);
    if (!route) return send(404, { error: 'not found' });
    let parsed: unknown = {};
    if (WRITES.includes(method.toUpperCase())) {
      if ((contentType ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') return send(400, { error: 'send the body as application/json' });
      const read = readJson(text);
      if ('error' in read) return send(400, { error: read.error });
      parsed = read.value;
    }
    // A route that throws answers 500, as lib/web.mjs does, instead of leaving the request open.
    try {
      const reply = await route.handler({ params: route.params, body: parsed, query: url.searchParams });
      send(reply.status, reply.body);
    } catch (e) {
      console.error(`fake api: ${method} ${url.pathname} failed: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) send(500, { error: FAILED });
      else res.destroy();
    }
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/api/events') {
      requests.push({ method: req.method ?? 'GET', path: url.pathname, query: url.search, contentType: null, body: null });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
      return; // kept open, as the factory does
    }
    if (url.pathname.startsWith('/api/')) {
      void api(req, res, url);
      return;
    }
    const file = join(dist, url.pathname);
    const found = file.startsWith(dist) && existsSync(file) && statSync(file).isFile() ? file : join(dist, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(found)] ?? 'application/octet-stream' });
    createReadStream(found).pipe(res);
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => new Promise<void>((done) => {
      server.close(() => {
        rmSync(dir, { recursive: true, force: true });
        done();
      });
      server.closeAllConnections();
    }),
  };
}
