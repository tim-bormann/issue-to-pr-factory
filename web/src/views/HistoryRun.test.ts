import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { makeInbox, makeQueued } from '../components/inbox/fixtures';
import { createAppRouter } from '../router';
import { useInboxStore } from '../stores/inbox';
import type { HistoryIssue, Queued } from '../types';
import HistoryRun from './HistoryRun.vue';

type IssueRun = HistoryIssue['runs'][number];

const H = Date.parse('2026-11-01T10:00:00Z');
const min = (m: number) => H + m * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const usage = { turns: 0, durationMs: 0, costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, models: [], denials: 0, reason: undefined };
const session = (name: string, seq: number, at: number, ms: number, confidence: number | null = null) =>
  ({ name, seq, at, confidence, limited: false, output: null, usage: { ...usage, durationMs: ms, turns: 4, tokensIn: 1000, cachedIn: 500, tokensOut: 100, costUsd: 0.2 } }) as IssueRun['sessions'][number];
const step = (name: string, at: number, ms: number, ok = true) => ({ step: name, start: iso(at), ms, ok });

const first: IssueRun = {
  issue: 409, index: 1, startedAt: min(0), endedAt: min(30), nextAt: min(100), stage: 'implement', limited: false,
  outcome: { kind: 'pull request', url: 'https://github.com/acme/web/pull/411' }, text: null, detail: null, more: null,
  usage: { ...usage, costUsd: 0.4, denials: 1 },
  steps: [step('setup', min(0), 60_000), step('checks', min(28), 120_000)],
  sessions: [session('gate', 1, min(1), 60_000, 62), session('implement', 2, min(12), 16 * 60_000)],
  waits: [{ from: min(2), to: min(12) }],
};
const second: IssueRun = {
  issue: 409, index: 2, startedAt: min(100), endedAt: min(110), nextAt: null, stage: 'review',
  outcome: { kind: 'stopped', label: 'agent could not finish', stage: 'review', questions: [] }, text: null, detail: null, more: null, limited: false, usage: { ...usage, costUsd: 0.1 },
  steps: [], sessions: [session('rework', 1, min(100), 10 * 60_000)], waits: [],
};
const issue: HistoryIssue = { issue: 409, title: 'Show the history', pullRequest: { number: 411, url: 'https://github.com/acme/web/pull/411', mergedAt: null, mergedBy: null, autoMerged: false }, runs: [first, second] };

// The history list, where the page finds the target of an issue that is not running: #409 is in target web.
const list = { runs: [{ issue: 409, target: 'web', repo: 'acme/web' }], failed: [] };
const isList = (url: string) => url === '/api/history' || url.startsWith('/api/history?');

/** A fetch that answers the history list with `list`, every other read with `status` and `body`, and notes each URL. */
function answer(status: number, body: unknown) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(isList(url) ? new Response(JSON.stringify(list), { status: 200 }) : new Response(JSON.stringify(body), { status }));
  });
  return urls;
}

/** Lets the reads answer: the history list's, then the run's, which starts once the list names the target. */
async function settle() {
  for (let i = 0; i < 3; i += 1) await flushPromises();
}

async function mountRun(path: string) {
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const page = mount(HistoryRun, { global: { plugins: [createPinia(), router] } });
  await settle();
  return { page, router };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(min(200));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('an unknown issue shows Run not found. with a link back', async () => {
  const urls = answer(404, { error: '#8 has no run logs' });
  const { page } = await mountRun('/history/web/8');
  expect(urls).toEqual(['/api/history/web/8']);
  expect(page.find('.empty').text()).toContain('Run not found.');
  expect(page.find('.empty a').attributes('href')).toBe('/history');
});

test('without ?run the newest run is shown, with the breadcrumb and title', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409');
  expect(page.find('.crumb').text()).toBe('History/#409 review');
  expect(page.find('.crumb a').attributes('href')).toBe('/history');
  expect(page.find('h1').text()).toBe('Show the history');
  expect(page.find('.head .oc').text()).toBe('⏸ stopped');
});

test('?run picks a run, and the page links to the issue\'s other runs', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('.crumb').text()).toBe('History/#409 implement');
  const links = page.findAll('[data-runs] a');
  expect(links.map((a) => [a.text(), a.attributes('href'), a.attributes('aria-current')])).toEqual([
    ['run 1', '/history/web/409?run=1', 'page'], ['run 2', '/history/web/409?run=2', undefined],
  ]);
});

test('an unknown ?run shows the newest', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=7');
  expect(page.find('.crumb').text()).toBe('History/#409 review');
});

test('the summary tiles show machine time, the wait, cost, sessions and denied', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  const tiles = page.findAll('.sum .card').map((c) => [c.find('.lbl').text(), c.find('.v').text()]);
  expect(tiles).toEqual([['machine time', '30m'], ['waited for you', '10m'], ['cost', '≈ $0.40'], ['sessions', '2'], ['denied', '1']]);
});

test('without waits there is no waited tile and no lane for you', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=2');
  expect(page.findAll('.sum .lbl').map((l) => l.text())).not.toContain('waited for you');
  expect(page.findAll('.lane-l').map((l) => l.text())).toEqual(['agent', 'factory']);
});

test("a run's lanes have widths that add up to 100%", async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.findAll('.lane-l').map((l) => l.text())).toEqual(['agent', 'factory', 'you']);
  const widths = page.findAll('.lanes .blk').map((b) => Number.parseFloat((b.element as HTMLElement).style.width));
  expect(widths.reduce((a, w) => a + w, 0)).toBeCloseTo(100, 4);
});

test('the timeline lists the steps, sessions and the wait in time order', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  const rows = page.findAll('.tl > .tr');
  expect(rows).toHaveLength(5);
  expect(rows[1].find('.tn').text()).toContain('gate');
  expect(rows[1].find('.tn').text()).toContain('confidence 62');
  expect(rows[1].find('.tm').text()).toBe('4 turns · 1m · 1.0k in (50% cached) · 100 out · ≈ $0.20');
  expect(rows[2].find('.ownerwait').text()).toContain('waited for you 10m');
});

test('the outcome card links to the pull request, a stop shows its label', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('[data-outcome] .oc').text()).toBe('✔ implement · pull request');
  expect(page.find('[data-outcome] a').attributes('href')).toBe('https://github.com/acme/web/pull/411');
  answer(200, issue);
  const two = await mountRun('/history/web/409?run=2');
  expect(two.page.find('[data-outcome] .oc').text()).toBe('⏸ review · stopped');
  expect(two.page.find('[data-outcome]').text()).toContain('agent could not finish');
});

test("a stopped run's outcome card shows the detail and the whole reason from the answer", async () => {
  const text = '🏭 **Factory stopped (review).**\n\nOne.\n\nTwo.';
  answer(200, { ...issue, runs: [first, { ...second, text, detail: 'Given detail', more: 'Given more' }] });
  const { page } = await mountRun('/history/web/409?run=2');
  expect(page.find('[data-outcome]').text()).toContain('Given detail');
  expect(page.find('[data-outcome] details').text()).toContain('Given more');
  expect(page.find('[data-outcome]').text()).not.toContain('One.');
});

test('the outcome card says what became of auto-merge, from the run\'s auto-merge step', async () => {
  const merged = { ...first, steps: [...first.steps, { ...step('auto-merge', min(30), 1000), result: 'not auto-merged: not simple (moderate)' }] };
  answer(200, { ...issue, runs: [merged, second] });
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('[data-outcome] [data-auto-merge]').text()).toBe('not auto-merged: not simple (moderate)');
  answer(200, issue);
  const old = await mountRun('/history/web/409?run=1');
  expect(old.page.find('[data-auto-merge]').exists()).toBe(false);
});

// 3 November 2026, 14:05 local time: the page shows its times in the local zone.
const MERGED_AT = new Date(2026, 10, 3, 14, 5).toISOString();

test('the outcome card says a pull request merged by auto-merge was, with the date and time', async () => {
  answer(200, { ...issue, pullRequest: { ...issue.pullRequest, mergedAt: MERGED_AT, mergedBy: 'web-flow', autoMerged: true } });
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('[data-outcome] [data-merged]').text()).toBe('merged by auto-merge · 2026-11-03 14:05');
});

test('the outcome card says who merged a pull request by hand, with the date and time', async () => {
  answer(200, { ...issue, pullRequest: { ...issue.pullRequest, mergedAt: MERGED_AT, mergedBy: 'dennis', autoMerged: false } });
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('[data-outcome] [data-merged]').text()).toBe('merged by dennis · 2026-11-03 14:05');
});

test('the outcome card of a pull request not merged has no merge line', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('[data-outcome] a').exists()).toBe(true);
  expect(page.find('[data-merged]').exists()).toBe(false);
  expect(page.find('[data-outcome]').text()).not.toContain('merged by');
});

test('the outcome card of a pull request not merged shows no #<n> note under the link', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('[data-outcome]').text()).not.toContain('#411');
});

test('while the run loads, the page shows the loading card', async () => {
  let reply: (r: Response) => void = () => {};
  vi.stubGlobal('fetch', (url: string) => (isList(url) ? Promise.resolve(new Response(JSON.stringify(list), { status: 200 }))
    : new Promise<Response>((resolve) => { reply = resolve; })));
  const { page } = await mountRun('/history/web/409');
  expect(page.find('[aria-busy="true"]').find('[role=status]').text()).toBe('Loading…');
  expect(page.find('.sk').exists()).toBe(true);
  reply(new Response(JSON.stringify(issue), { status: 200 }));
  await settle();
  expect(page.find('[role=status]').exists()).toBe(false);
  expect(page.find('h1').text()).toBe('Show the history');
});

/** A fetch that answers the history list and the first read of the run with `body`, keeps every later read waiting, and notes each URL. */
function firstOnly(body: unknown) {
  const urls: string[] = [];
  let runReads = 0;
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    if (isList(url)) return Promise.resolve(new Response(JSON.stringify(list), { status: 200 }));
    runReads += 1;
    return runReads === 1 ? Promise.resolve(new Response(JSON.stringify(body), { status: 200 })) : new Promise<Response>(() => {});
  });
  return urls;
}

test('a second visit shows the kept run at once, and says how old it is', async () => {
  firstOnly(issue);
  const pinia = createPinia();
  const router = createAppRouter(createMemoryHistory());
  await router.push('/history/web/409');
  vi.setSystemTime(min(197));
  const visit = mount(HistoryRun, { global: { plugins: [pinia, router] } });
  await settle();
  visit.unmount();
  vi.setSystemTime(min(200));
  await router.push('/history/web/409'); // the router went back to its start when the last app unmounted
  const page = mount(HistoryRun, { global: { plugins: [pinia, router] } });
  expect(page.find('h1').text()).toBe('Show the history');
  expect(page.find('.head').text()).toContain('updated 3 min ago');
});

test('Reload reads the run with fresh=1, and shows that it reads', async () => {
  const urls = firstOnly(issue);
  const { page } = await mountRun('/history/web/409');
  await page.find('.head button[aria-label=Reload]').trigger('click');
  expect(urls).toEqual(['/api/history/web/409', '/api/history/web/409?fresh=1']);
  expect(page.find('.head [role=status]').text()).toBe('Refreshing…');
  expect(page.find('h1').text()).toBe('Show the history');
});

test('the stage, the step kinds and the summary tiles explain themselves on hover', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('.head .chip').attributes('title')).toBe('The stage this run did');
  expect(page.find('.tl .tn .chip').attributes('title')).toBe('A step the factory runs itself, no agent');
  expect(page.findAll('.sum .card').map((c) => c.attributes('title'))).toEqual([
    'How long the factory and its agents worked', 'How long the run waited for you', 'What the run cost: an estimate at API list price, not your bill',
    'Agent sessions the run started', 'Tool calls the agent was denied',
  ]);
});

test('the run links and the pull request link say where they go on hover', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.findAll('[data-runs] a').map((a) => a.attributes('title'))).toEqual(['Show run 1 of #409', 'Show run 2 of #409']);
  expect(page.find('[data-outcome] a').attributes('title')).toBe('Open the pull request on GitHub in a new tab');
});

const stopText = '🏭 **Factory stopped (review).**\n\nThe agent could not finish.\n\n**What happened**\n\nThe tests in `a.test.ts` kept failing.';

test("a stop's outcome card shows the reason's first paragraph, and the whole reason under Details", async () => {
  const more = 'The agent could not finish.\n\n**What happened**\n\nThe tests in `a.test.ts` kept failing.';
  answer(200, { ...issue, runs: [first, { ...second, text: stopText, detail: 'The agent could not finish.', more }] });
  const { page } = await mountRun('/history/web/409?run=2');
  const card = page.find('[data-outcome]');
  expect(card.find('.reason').text()).toBe('The agent could not finish.');
  expect(card.find('details summary').text()).toBe('Details');
  expect(card.find('details').text()).toContain('The tests in a.test.ts kept failing.');
  expect(card.find('details code').text()).toBe('a.test.ts');
});

test("a not-clear stop's outcome card lists its questions under the reason, outside Details", async () => {
  const detail = 'This issue is not clear enough to build without guessing (confidence 60 of 100, needs 70).';
  const more = `${detail}\n\nQuestions:\n\n1. Should this run build that plan?\n   a. yes\n   b. no`;
  const outcome = { kind: 'stopped' as const, label: 'not clear enough', stage: 'gate', questions: ['Should this run build that plan?', 'Which `page`?'] };
  answer(200, { ...issue, runs: [first, { ...second, outcome, text: `🏭 **Factory stopped (gate).**\n\n${more}`, detail, more }] });
  const { page } = await mountRun('/history/web/409?run=2');
  const card = page.find('[data-outcome]');
  const listed = card.findAll('ol.questions > li');
  expect(listed.map((li) => li.text())).toEqual(['Should this run build that plan?', 'Which page?']);
  expect(card.find('ol.questions code').text()).toBe('page');
  expect(card.find('details ol.questions').exists()).toBe(false);
  expect(card.find('.reason + ol.questions + details').exists()).toBe(true);
});

test("another stop's outcome card lists no questions", async () => {
  answer(200, { ...issue, runs: [first, { ...second, text: stopText, detail: 'The agent could not finish.', more: 'More.' }] });
  const { page } = await mountRun('/history/web/409?run=2');
  expect(page.find('[data-outcome] .questions').exists()).toBe(false);
});

test("a write-up's outcome card shows the write-up under Details", async () => {
  const writeup = '🏭 **Write-up**\n\n## Cause\n\nThe list is unsorted.';
  answer(200, { ...issue, runs: [{ ...second, outcome: { kind: 'write-up' }, stage: 'explore', text: writeup }] });
  const { page } = await mountRun('/history/web/409');
  const card = page.find('[data-outcome]');
  expect(card.find('details summary').text()).toBe('Details');
  expect(card.find('details h2').text()).toBe('Cause');
  expect(card.find('details').text()).toContain('The list is unsorted.');
});

test('a run without its comment, or with a pull request, has no Details in the outcome card', async () => {
  answer(200, { ...issue, runs: [{ ...first, text: 'Opened https://github.com/acme/web/pull/411' }, second] });
  const { page } = await mountRun('/history/web/409?run=1');
  expect(page.find('[data-outcome] details').exists()).toBe(false);
  answer(200, issue);
  const two = await mountRun('/history/web/409?run=2');
  expect(two.page.find('[data-outcome] details').exists()).toBe(false);
});

test("a session's decisions open from its timeline row", async () => {
  const gate = { ...first.sessions[0], output: { confidence: 62, difficulty: 'normal', files: ['a.ts'], scores: { clarity: 3 } } };
  answer(200, { ...issue, runs: [{ ...first, sessions: [gate, first.sessions[1]] }, second] });
  const { page } = await mountRun('/history/web/409?run=1');
  const rows = page.findAll('.tl > .tr');
  expect(rows[1].find('details.decisions summary').text()).toBe('Decisions');
  expect(rows[1].findAll('details.decisions dt').map((d) => d.text())).toEqual(['difficulty', 'files', 'scores']);
  expect(rows[1].findAll('details.decisions dd').map((d) => d.text())).toEqual(['normal', 'a.ts', 'clarity 3']);
  expect(rows[3].find('details.decisions').exists()).toBe(false);
});

test("a factory step's name and an agent session's name have their hover, as do their blocks", async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=1');
  const names = page.findAll('.tl .tn .tn-name');
  expect(names[0].text()).toBe('setup');
  expect(names[0].attributes('title')).toBe("Runs the target's setup commands in the worktree, before the agent starts.");
  expect(names[1].text()).toBe('gate');
  expect(names[1].attributes('title')).toBe('Read the issue and the code, and judged whether it can be built as written. Changes no file.');
  const blocks = page.findAll('.lanes .blk').map((b) => b.attributes('title'));
  expect(blocks).toContain("setup\nRuns the target's setup commands in the worktree, before the agent starts.");
});

async function mountQueued(path: string, queued: Queued[]) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useInboxStore().inbox = makeInbox({ queued });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const page = mount(HistoryRun, { global: { plugins: [pinia, router] } });
  await settle();
  return page;
}

const stoppedFirst: IssueRun = { ...first, outcome: { kind: 'stopped', label: 'not clear enough', stage: 'gate', questions: [] } };

test('the newest stopped run of a queued issue says queued, and the outcome card that it was answered', async () => {
  answer(200, { ...issue, runs: [stoppedFirst, second] });
  const page = await mountQueued('/history/score-pad/409', [makeQueued(409)]);
  expect(page.find('.head .oc').text()).toBe('↻ queued');
  expect(page.find('.head .oc').classes()).toContain('oc-unknown');
  expect(page.find('[data-outcome] .oc').text()).toBe('⏸ review · stopped');
  expect(page.find('[data-queued]').text()).toBe('Answered: queued, runs when a slot is free');
});

test('the Answered line says what a queued issue waits for', async () => {
  answer(200, issue);
  const page = await mountQueued('/history/score-pad/409', [makeQueued(412, { slot: 409, waitsFor: ['#420'] })]);
  expect(page.find('[data-queued]').text()).toBe('Answered: queued, waits for #420');
});

test('an older stopped run of a queued issue still says stopped', async () => {
  answer(200, { ...issue, runs: [stoppedFirst, second] });
  const page = await mountQueued('/history/web/409?run=1', [makeQueued(409)]);
  expect(page.find('.head .oc').text()).toBe('⏸ stopped');
  expect(page.find('[data-queued]').exists()).toBe(false);
});

test('a stopped run of an issue not queued says stopped', async () => {
  answer(200, issue);
  const page = await mountQueued('/history/web/409', [makeQueued(5)]);
  expect(page.find('.head .oc').text()).toBe('⏸ stopped');
  expect(page.find('[data-queued]').exists()).toBe(false);
});

test('the run is read in the target the URL names, and the history list is not read', async () => {
  const urls = answer(200, issue);
  const { page } = await mountRun('/history/web/409');
  expect(urls).toEqual(['/api/history/web/409']);
  expect(page.find('h1').text()).toBe('Show the history');
});

test('a queued issue of the same number in another target leaves the run stopped', async () => {
  answer(200, { ...issue, runs: [first, { ...stoppedFirst, index: 2 }] });
  const page = await mountQueued('/history/web/409', [makeQueued(409, { target: 'api' })]);
  expect(page.find('.head .oc').text()).toBe('⏸ stopped');
});

test("the denied tile opens the shown run's own refused calls, also from a session without a result", async () => {
  const read = { tool: 'Read', input: '/tmp/x/web.diff', reason: 'Not allowed.' };
  const withRefusals = (run: IssueRun, refusals: (typeof read)[]): IssueRun => ({
    ...run, usage: { ...run.usage, denials: refusals.length }, sessions: run.sessions.map((s, i) => ({ ...s, usage: null, refusals: i === 0 ? refusals : [] })),
  });
  const wrote = { tool: 'Write', input: '/tmp/x/edit.py', reason: 'Not allowed.' };
  answer(200, { ...issue, runs: [withRefusals(first, [wrote]), withRefusals(second, [read, read, read])] });
  const { page, router } = await mountRun('/history/web/409?run=2');
  const button = page.find('.sum button');
  expect(button.text()).toBe('3');
  expect(page.find('[data-refusals]').exists()).toBe(false);
  await button.trigger('click');
  expect(page.findAll('[data-refusals] li')).toHaveLength(1);
  const row = page.find('[data-refusals] li').text();
  for (const part of ['Read', '×3', '/tmp/x/web.diff', 'review · rework session', 'Not allowed.']) expect(row).toContain(part);

  await router.push('/history/web/409?run=1');
  await settle();
  expect(page.find('[data-refusals]').text()).toContain('/tmp/x/edit.py');
  expect(page.find('[data-refusals]').text()).not.toContain('web.diff');
});

test('a run with nothing denied has no list to open', async () => {
  answer(200, issue);
  const { page } = await mountRun('/history/web/409?run=2');
  expect(page.find('.sum button').exists()).toBe(false);
});
