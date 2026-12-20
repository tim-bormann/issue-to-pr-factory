import { mount } from '@vue/test-utils';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../../router';
import { makeInbox, makeQueued } from '../inbox/fixtures';
import { useCockpitStore } from '../../stores/cockpit';
import { useInboxStore } from '../../stores/inbox';
import type { Run } from '../../types';
import RunRail from './RunRail.vue';

const NOW = 1_000_000_000;

function run(issue: number, over: Partial<Run> = {}): Run {
  return {
    issue, stage: 'implement', title: `Issue ${issue}`, status: 'running', startedAt: NOW, session: null, step: null, lastStepAt: null,
    endedAt: null, end: null, costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, denials: 0, sessions: 0, steps: [], activity: [],
    ...over,
  };
}

let pinia: Pinia;

async function mountRail(runs: Run[]) {
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs });
  const router = createAppRouter(createMemoryHistory());
  await router.push('/live');
  return mount(RunRail, { global: { plugins: [pinia, router] } });
}

const issues = (rail: Awaited<ReturnType<typeof mountRail>>, section: string) =>
  rail.findAll(`[data-section=${section}] .rrow .tag`).map((t) => t.text());

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  vi.useRealTimers();
});

test('running runs are listed oldest first', async () => {
  const rail = await mountRail([run(2, { startedAt: NOW - 1000 }), run(1, { startedAt: NOW - 5000 }), run(3, { startedAt: NOW })]);
  expect(issues(rail, 'running')).toEqual(['#1', '#2', '#3']);
});

test('ended runs are listed newest first, at most three', async () => {
  const ended = (issue: number, endedAt: number) => run(issue, { status: 'done', endedAt, end: 'merged' });
  const rail = await mountRail([ended(1, NOW - 4000), ended(2, NOW - 1000), ended(3, NOW - 3000), ended(4, NOW - 2000), run(5)]);
  expect(issues(rail, 'finished')).toEqual(['#2', '#4', '#3']);
  expect(issues(rail, 'running')).toEqual(['#5']);
});

test('stopped runs are listed newest first, at most three, and take no Finished row', async () => {
  const ended = (issue: number, status: Run['status'], endedAt: number) => run(issue, { status, endedAt });
  const rail = await mountRail([
    ended(1, 'parked', NOW - 5000), ended(2, 'failed', NOW - 2000), ended(3, 'parked', NOW - 4000), ended(4, 'parked', NOW - 3000),
    ended(5, 'done', NOW - 9000),
  ]);
  expect(issues(rail, 'stopped')).toEqual(['#2', '#4', '#3']);
  expect(issues(rail, 'finished')).toEqual(['#5']);
});

test("a stopped row links to its issue's History", async () => {
  const rail = await mountRail([run(13, { status: 'parked', endedAt: NOW, end: 'stopped by you' })]);
  expect(rail.find('[data-section=stopped] a.rrow').attributes('href')).toBe('/history/13');
});

test('a 120-character title has the ellipsis class', async () => {
  const title = 'x'.repeat(120);
  const rail = await mountRail([run(1, { title })]);
  expect(rail.find('.rr-title').text()).toBe(title);
});

test('a running row shows stage · step and when it started', async () => {
  const rail = await mountRail([run(1, { stage: 'review', step: 'checks', startedAt: NOW - 5 * 60_000 })]);
  const row = rail.find('[data-section=running] .rrow');
  expect(row.find('.rr-meta').text()).toBe('review · checks');
  expect(row.find('[data-ago]').text()).toBe('5m');
  expect(row.find('.dot').classes()).toContain('run');
});

test('a running row links to the run on Live', async () => {
  const rail = await mountRail([run(13)]);
  expect(rail.find('[data-section=running] a.rrow').attributes('href')).toBe('/live?run=13');
});

test('a finished row shows stage · end, and its dot by status', async () => {
  const rail = await mountRail([
    run(1, { status: 'done', endedAt: NOW - 1000, end: 'merged' }),
    run(2, { status: 'parked', endedAt: NOW - 2000, end: 'needs a human' }),
    run(3, { status: 'failed', endedAt: NOW - 3000, end: 'checks failed', stage: 'review' }),
  ]);
  const rows = [...rail.findAll('[data-section=finished] .rrow'), ...rail.findAll('[data-section=stopped] .rrow')];
  expect(rows.map((r) => r.find('.rr-meta').text())).toEqual(['implement · merged', 'implement · needs a human', 'review · checks failed']);
  expect(rows[0].find('.dot').classes()).toContain('done');
  expect(rows[2].find('.dot').classes()).toContain('fail');
  expect(issues(rail, 'finished')).toEqual(['#1']);
  expect(issues(rail, 'stopped')).toEqual(['#2', '#3']);
});

test("a parked run's dot has tone wait", async () => {
  const rail = await mountRail([run(1, { status: 'parked', endedAt: NOW, end: 'needs a human' })]);
  expect(rail.find('[data-section=stopped] .dot').classes()).toContain('wait');
  expect(issues(rail, 'finished')).toEqual([]);
});

test('nothing running says none', async () => {
  const rail = await mountRail([]);
  expect(rail.find('[data-section=running]').text()).toContain('none');
});

test('no parked or failed run says none under Stopped', async () => {
  const rail = await mountRail([run(1, { status: 'done', endedAt: NOW, end: 'merged' })]);
  expect(issues(rail, 'stopped')).toEqual([]);
  expect(rail.find('[data-section=stopped] .none').text()).toBe('none');
  expect(rail.find('[data-section=finished] .none').exists()).toBe(false);
});

test('no ended run says none under Finished', async () => {
  const rail = await mountRail([run(1, { status: 'parked', endedAt: NOW })]);
  expect(rail.find('[data-section=finished] .none').text()).toBe('none');
  expect(rail.find('[data-section=stopped] .none').exists()).toBe(false);
});

test('the ended sections are Stopped, then Finished', async () => {
  const rail = await mountRail([run(1), run(2, { status: 'done', endedAt: NOW, end: 'merged' }), run(3, { status: 'parked', endedAt: NOW })]);
  expect(rail.findAll('section[data-section]').map((s) => s.attributes('data-section'))).toEqual(['running', 'queued', 'stopped', 'finished']);
});

test('the rail ends with the page links', async () => {
  const rail = await mountRail([]);
  expect(rail.find('.nav a').text()).toBe('Live');
});

async function mountRailAt(path: string, runs: Run[]) {
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  return mount(RunRail, { global: { plugins: [pinia, router] } });
}

const active = (rail: Awaited<ReturnType<typeof mountRail>>) =>
  rail.findAll('[data-section=running] .rrow.active .tag').map((t) => t.text());

test('on Live, the row of the oldest running run is active when none is selected', async () => {
  const rail = await mountRailAt('/live', [run(2, { startedAt: NOW - 1000 }), run(1, { startedAt: NOW - 5000 })]);
  expect(active(rail)).toEqual(['#1']);
});

test('on Live, the row of the run in ?run is active', async () => {
  const rail = await mountRailAt('/live?run=2', [run(2, { startedAt: NOW - 1000 }), run(1, { startedAt: NOW - 5000 })]);
  expect(active(rail)).toEqual(['#2']);
});

test('off Live, no row is active', async () => {
  const rail = await mountRailAt('/run/1', [run(1)]);
  expect(active(rail)).toEqual([]);
});

test("a finished row links to its issue's History", async () => {
  const rail = await mountRail([run(13, { status: 'done', endedAt: NOW, end: 'merged' })]);
  expect(rail.find('[data-section=finished] a.rrow').attributes('href')).toBe('/history/13');
});

test('while connecting, the rail draws placeholder rows for Running and Queued and keeps the pages', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/live');
  const rail = mount(RunRail, { global: { plugins: [pinia, router] } });
  const runs = rail.find('.rail-runs');
  expect(runs.attributes('aria-hidden')).toBe('true');
  expect(runs.findAll('.lbl').map((l) => l.text())).toEqual(['Running', 'Queued']);
  expect(runs.findAll('.rrow')).toHaveLength(3);
  expect(runs.findAll('.sk').length).toBe(9);
  expect(rail.find('[data-section=finished]').exists()).toBe(false);
  expect(rail.find('a[href="/inbox"]').exists()).toBe(true);
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [run(1)] });
  await rail.vm.$nextTick();
  expect(rail.find('.sk').exists()).toBe(false);
  expect(issues(rail, 'running')).toEqual(['#1']);
});

test('a running row says where it goes and what its time is on hover', async () => {
  const rail = await mountRail([run(13)]);
  const row = rail.find('[data-section=running] a.rrow');
  expect(row.attributes('title')).toBe('Show #13 on Live');
  expect(row.find('.when').attributes('title')).toBe('How long ago the run started');
});

test('a finished row says where it goes and what its time is on hover', async () => {
  const rail = await mountRail([run(13, { status: 'done', endedAt: NOW, end: 'merged' })]);
  const row = rail.find('[data-section=finished] a.rrow');
  expect(row.attributes('title')).toBe('Open the history of #13');
  expect(row.find('.when').attributes('title')).toBe('How long ago the run ended');
});

test('Queued lists what the factory takes next, after Running, with what each waits for', async () => {
  const rail = await mountRail([run(5)]);
  useInboxStore().inbox = makeInbox({ queued: [makeQueued(420), makeQueued(423, { waitsFor: ['#420', 'acme/x#2'] }), makeQueued(5)] });
  await rail.vm.$nextTick();
  expect(rail.findAll('[data-section]').map((s) => s.attributes('data-section'))).toEqual(['running', 'queued', 'stopped', 'finished']);
  expect(issues(rail, 'queued')).toEqual(['#420', '#423']);
  expect(rail.find('[data-section=queued] .rail-h').text()).toBe('Queued2');
  expect(rail.findAll('[data-section=queued] .rr-meta').map((m) => m.text())).toEqual(['waits for a free slot', 'waits for #420, acme/x#2']);
});

test('an empty queue says empty', async () => {
  const rail = await mountRail([]);
  useInboxStore().inbox = makeInbox();
  await rail.vm.$nextTick();
  expect(rail.find('[data-section=queued]').text()).toContain('empty');
});

test('while the inbox is not read, Queued shows a dash, not empty', async () => {
  const rail = await mountRail([]);
  const queued = rail.find('[data-section=queued]');
  expect(queued.find('.rail-h').text()).toBe('Queued—');
  expect(queued.text()).not.toContain('empty');
  useInboxStore().error = 'network';
  await rail.vm.$nextTick();
  expect(queued.find('.rail-h').text()).toBe('Queued—');
  expect(queued.text()).not.toContain('empty');
});

test('a stopped run whose issue is queued again is listed under Queued only', async () => {
  const rail = await mountRail([
    run(609, { status: 'parked', endedAt: NOW - 1000, end: 'This issue is not clear' }),
    run(7, { status: 'parked', endedAt: NOW - 2000, end: 'needs a human' }),
  ]);
  useInboxStore().inbox = makeInbox({ queued: [makeQueued(612, { slot: 609 })], open: { 'score-pad': [609, 7, 612] } });
  await rail.vm.$nextTick();
  expect(issues(rail, 'stopped')).toEqual(['#7']);
  expect(issues(rail, 'queued')).toContain('#612');
  const stopped = rail.find('[data-section=stopped] .rrow');
  expect(stopped.find('.rr-meta').text()).toBe('implement · needs a human');
  expect(stopped.find('.dot').classes()).toContain('wait');
});

test('answered runs do not take one of the three Stopped places', async () => {
  const rail = await mountRail([
    run(1, { status: 'parked', endedAt: NOW - 1000, end: 'a' }),
    run(2, { status: 'parked', endedAt: NOW - 2000, end: 'b' }),
    run(3, { status: 'parked', endedAt: NOW - 3000, end: 'c' }),
    run(4, { status: 'parked', endedAt: NOW - 4000, end: 'd' }),
  ]);
  useInboxStore().inbox = makeInbox({ queued: [makeQueued(1, { slot: 1 })], open: { 'score-pad': [1, 2, 3, 4] } });
  await rail.vm.$nextTick();
  expect(issues(rail, 'stopped')).toEqual(['#2', '#3', '#4']);
});

test('until the inbox is read, a stopped run shows its reason', async () => {
  const rail = await mountRail([run(609, { status: 'parked', endedAt: NOW, end: 'This issue is not clear' })]);
  expect(rail.find('[data-section=stopped] .rr-meta').text()).toBe('implement · This issue is not clear');
  expect(rail.find('[data-section=stopped] .dot').classes()).toContain('wait');
});

test('a stopped run whose issue is closed is listed neither under Stopped nor under Finished; an open one keeps its reason', async () => {
  const rail = await mountRail([
    run(197, { status: 'parked', endedAt: NOW - 1000, end: 'could not check two screenshots' }),
    run(198, { status: 'failed', endedAt: NOW - 2000, end: 'checks failed' }),
    run(7, { status: 'parked', endedAt: NOW - 3000, end: 'needs a human' }),
  ]);
  useInboxStore().inbox = makeInbox({ open: { 'score-pad': [7] } });
  await rail.vm.$nextTick();
  expect(issues(rail, 'stopped')).toEqual(['#7']);
  expect(issues(rail, 'finished')).toEqual([]);
  expect(rail.find('[data-section=stopped] .rr-meta').text()).toBe('implement · needs a human');
});

test('a stopped run whose issue is closed does not take one of the three Stopped places', async () => {
  const rail = await mountRail([
    run(1, { status: 'parked', endedAt: NOW - 1000, end: 'a' }),
    run(2, { status: 'parked', endedAt: NOW - 2000, end: 'b' }),
    run(3, { status: 'failed', endedAt: NOW - 3000, end: 'c' }),
    run(4, { status: 'parked', endedAt: NOW - 4000, end: 'd' }),
  ]);
  useInboxStore().inbox = makeInbox({ open: { 'score-pad': [2, 3, 4] } });
  await rail.vm.$nextTick();
  expect(issues(rail, 'stopped')).toEqual(['#2', '#3', '#4']);
});

test('a finished run whose issue is closed stays under Finished', async () => {
  const rail = await mountRail([run(13, { status: 'done', endedAt: NOW, end: 'merged' })]);
  useInboxStore().inbox = makeInbox({ open: {} });
  await rail.vm.$nextTick();
  expect(issues(rail, 'finished')).toEqual(['#13']);
});

test('the same issue running in two targets is two rows, and only the shown one is active', async () => {
  const rail = await mountRailAt('/live', [run(12, { target: 'web', startedAt: NOW - 5000 }), run(12, { target: 'api', startedAt: NOW - 1000 })]);
  expect(issues(rail, 'running')).toEqual(['#12', '#12']);
  expect(rail.findAll('[data-section=running] .rrow').map((r) => r.classes().includes('active'))).toEqual([true, false]);
});

test('the same issue stopped in two targets is two rows under Stopped', async () => {
  const rail = await mountRail([
    run(12, { target: 'web', status: 'parked', endedAt: NOW - 1000 }), run(12, { target: 'api', status: 'parked', endedAt: NOW - 2000 }),
  ]);
  expect(issues(rail, 'stopped')).toEqual(['#12', '#12']);
});

test("a stopped run is closed when its own target's issue is closed, even if another target has that number open", async () => {
  const rail = await mountRail([
    run(12, { target: 'web', status: 'parked', endedAt: NOW - 1000, end: 'a' }), run(12, { target: 'api', status: 'parked', endedAt: NOW - 2000, end: 'b' }),
  ]);
  useInboxStore().inbox = makeInbox({ open: { api: [12] } });
  await rail.vm.$nextTick();
  expect(rail.findAll('[data-section=stopped] .rr-meta').map((m) => m.text())).toEqual(['implement · b']);
});
