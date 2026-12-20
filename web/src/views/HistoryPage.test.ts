import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router';
import type { HistoryItem } from '../types';
import HistoryPage from './HistoryPage.vue';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const usage = { turns: 0, durationMs: 0, costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, models: [], denials: 0, reason: undefined };

function item(issue: number, over: Partial<HistoryItem> = {}): HistoryItem {
  return {
    issue, index: 1, title: `Issue ${issue}`, startedAt: NOW - 3_600_000, endedAt: NOW - 3_000_000, nextAt: null, stage: 'implement', limited: false,
    outcome: { kind: 'pull request', url: `https://github.com/acme/web/pull/${issue + 1}` }, usage, sessionCount: 2, stepCount: 3, ...over,
  };
}

const runs = [
  item(409, { index: 2, title: 'Show the history on the cockpit page', usage: { ...usage, costUsd: 1.25 } }),
  item(410, { title: 'Stats for the owner', stage: 'review', outcome: { kind: 'stopped', label: 'agent could not finish', stage: 'review', questions: [] }, usage: { ...usage, denials: 2 } }),
  item(409, { title: 'Show the history on the cockpit page', usage: { ...usage, costUsd: 0.5 } }),
  item(12, { title: 'Fix the History link', stage: 'review', outcome: { kind: 'pushed' } }),
];

function answer(status: number, body: unknown) {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

async function mountPage() {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/history');
  const page = mount(HistoryPage, { global: { plugins: [createPinia(), router] } });
  await flushPromises();
  return { page, router };
}

const shown = (page: Awaited<ReturnType<typeof mountPage>>['page']) => page.findAll('tbody tr').map((r) => r.find('.tag').text());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('lists every run, one row per run, newest first, as the server sends them', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  expect(shown(page)).toEqual(['#409', '#410', '#409', '#12']);
  expect(page.text()).toContain('4 runs');
});

test('a row links to its run of the issue', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  expect(page.findAll('tbody tr .ti a').map((a) => a.attributes('href'))).toEqual(['/history/409?run=2', '/history/410?run=1', '/history/409?run=1', '/history/12?run=1']);
});

test('the search finds #409 and part of a title', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  await page.find('input[type=search]').setValue('#409');
  expect(shown(page)).toEqual(['#409', '#409']);
  await page.find('input[type=search]').setValue('history LINK');
  expect(shown(page)).toEqual(['#12']);
});

test('the stage and outcome filters combine with each other and the search', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  await page.find('select[data-filter=stage]').setValue('review');
  expect(shown(page)).toEqual(['#410', '#12']);
  await page.find('select[data-filter=outcome]').setValue('stopped');
  expect(shown(page)).toEqual(['#410']);
  await page.find('input[type=search]').setValue('fix');
  expect(shown(page)).toEqual([]);
});

test('the outcome filter offers the six outcomes of the API', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  expect(page.findAll('select[data-filter=outcome] option').map((o) => o.attributes('value'))).toEqual(['all', 'pull request', 'stopped', 'write-up', 'pushed', 'usage limit', 'unknown']);
});

test("a stop shows its label as a note, a pull request its number", async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  const oc = page.findAll('tbody tr .oc');
  expect(oc[1].text()).toBe('⏸ stopped agent could not finish');
  expect(oc[0].text()).toBe('✔ pull request #410');
});

test('the totals add up the runs shown', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  await page.find('input[type=search]').setValue('409');
  expect(page.find('[data-totals]').text()).toBe('total ≈ $1.75 · 20m machine');
});

test('no run that matches shows the empty state', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  await page.find('input[type=search]').setValue('nothing like this');
  expect(page.find('table').exists()).toBe(false);
  expect(page.find('.empty').text()).toContain('No runs match.');
});

test('a run without a title shows its number', async () => {
  answer(200, { runs: [item(5, { title: null })] });
  const { page } = await mountPage();
  expect(page.find('tbody .ti a').text()).toBe('#5');
});

test('an error of the server is shown', async () => {
  answer(502, { error: 'could not read GitHub: gh: no network' });
  const { page } = await mountPage();
  expect(page.find('[role=alert]').text()).toContain('could not read GitHub: gh: no network');
});

test('a run that ended under a minute ago shows "now", not "now ago"', async () => {
  answer(200, { runs: [item(5, { endedAt: NOW - 10_000 }), item(6)] });
  const { page } = await mountPage();
  const when = page.findAll('tbody tr').map((r) => r.findAll('td').at(-1)?.text());
  expect(when).toEqual(['now', '50m ago']);
});

test('the outcome filter shows each outcome with its mark', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  expect(page.findAll('select[data-filter=outcome] option').map((o) => o.text())).toEqual(['All outcomes', '✔ pull request', '⏸ stopped', '✔ write-up', '✔ pushed', '⏳ usage limit', '? unknown']);
});

test('while the history loads, the page shows the loading card and no totals or run count', async () => {
  let reply: (r: Response) => void = () => {};
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { reply = resolve; }));
  const { page } = await mountPage();
  expect(page.find('[role=status]').text()).toBe('Loading…');
  expect(page.find('[data-totals]').exists()).toBe(false);
  expect(page.find('.head .dim').exists()).toBe(false);
  expect(page.text()).not.toContain('No runs match.');
  reply(new Response(JSON.stringify({ runs }), { status: 200 }));
  await flushPromises();
  expect(page.find('[role=status]').exists()).toBe(false);
  expect(page.text()).toContain('4 runs');
  expect(page.find('[data-totals]').exists()).toBe(true);
  expect(shown(page)).toEqual(['#409', '#410', '#409', '#12']);
});

test('while the history loads, the table is a busy skeleton and the filters can be used', async () => {
  vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
  const { page } = await mountPage();
  const busy = page.find('[aria-busy="true"]');
  expect(busy.find('[role=status]').text()).toBe('Loading…');
  expect(busy.findAll('tbody tr')).toHaveLength(8);
  expect(busy.findAll('.sk').length).toBeGreaterThan(8);
  await page.find('select[data-filter=stage]').setValue('review');
  expect((page.find('select[data-filter=stage]').element as HTMLSelectElement).value).toBe('review');
});

/** A fetch that answers the first read with `body`, keeps every later read waiting, and notes each URL. */
function firstOnly(body: unknown) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return urls.length === 1 ? Promise.resolve(new Response(JSON.stringify(body), { status: 200 })) : new Promise<Response>(() => {});
  });
  return urls;
}

test('a second visit shows the kept runs at once, and says how old they are', async () => {
  firstOnly({ runs });
  const pinia = createPinia();
  const router = createAppRouter(createMemoryHistory());
  await router.push('/history');
  vi.setSystemTime(NOW - 3 * 60_000);
  mount(HistoryPage, { global: { plugins: [pinia, router] } }).unmount();
  await flushPromises();
  vi.setSystemTime(NOW);
  const page = mount(HistoryPage, { global: { plugins: [pinia, router] } });
  expect(shown(page)).toEqual(['#409', '#410', '#409', '#12']);
  expect(page.find('.head').text()).toContain('updated 3 min ago');
});

test('Reload reads the history with fresh=1, and shows that it reads', async () => {
  const urls = firstOnly({ runs });
  const { page } = await mountPage();
  await page.find('.head button[aria-label=Reload]').trigger('click');
  expect(urls).toEqual(['/api/history', '/api/history?fresh=1']);
  expect(page.find('.head [role=status]').text()).toBe('Refreshing…');
  expect(shown(page)).toEqual(['#409', '#410', '#409', '#12']);
});

test('a failed reload keeps the runs and shows the error in the header', async () => {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(urls.length === 1 ? new Response(JSON.stringify({ runs }), { status: 200 }) : new Response('{"error":"gh failed"}', { status: 502 }));
  });
  const { page } = await mountPage();
  await page.find('.head button[aria-label=Reload]').trigger('click');
  await flushPromises();
  expect(shown(page)).toEqual(['#409', '#410', '#409', '#12']);
  expect(page.find('.head [role=alert]').text()).toBe('could not refresh: gh failed');
});

test('the filters, the stage chip and the column heads explain themselves on hover', async () => {
  answer(200, { runs });
  const { page } = await mountPage();
  expect(page.find('[data-filter=stage]').attributes('title')).toBe('Show only runs of this stage');
  expect(page.find('[data-filter=outcome]').attributes('title')).toBe('Show only runs that ended this way');
  expect(page.find('tbody tr .chip').attributes('title')).toBe('The stage this run did');
  expect(page.find('[data-totals]').attributes('title')).toBe('What the runs shown cost (an estimate at API list price, not your bill), and how long they ran');
  expect(page.findAll('thead th').map((th) => th.attributes('title'))).toEqual([
    undefined, undefined, undefined, 'Agent sessions the run started', 'How long the run took', 'What the run cost: an estimate at API list price, not your bill',
    'Tool calls the agent was denied', undefined,
  ]);
});
