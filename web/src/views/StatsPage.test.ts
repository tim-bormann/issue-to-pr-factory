import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeStats } from '../components/stats/fixtures';
import type { Stats } from '../types';
import StatsPage from './StatsPage.vue';

let asked: string[];

/** A fetch that answers each `/api/stats?days=N` with `answer(N)`. */
function serve(answer: (days: number) => Stats) {
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    const days = Number(new URL(url, 'http://x').searchParams.get('days'));
    return Promise.resolve(new Response(JSON.stringify(answer(days)), { status: 200 }));
  });
}

beforeEach(() => { asked = []; });
afterEach(() => vi.unstubAllGlobals());

test('the page opens on 30 days', async () => {
  serve((days) => makeStats({ days }));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(asked).toEqual(['/api/stats?days=30']);
  expect(page.find('[aria-pressed="true"]').text()).toBe('30 days');
});

test('switching the period loads that period', async () => {
  serve((days) => makeStats({ days, totals: { ...makeStats().totals, pullRequests: days } }));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  const seven = page.findAll('.range button').find((b) => b.text() === '7 days');
  await seven?.trigger('click');
  await flushPromises();
  expect(asked).toEqual(['/api/stats?days=30', '/api/stats?days=7']);
  expect(page.find('[aria-pressed="true"]').text()).toBe('7 days');
  expect(page.find('.tile .v').text()).toBe('7');
});

test('an answer for a period no longer chosen is dropped', async () => {
  const waiting: ((r: Response) => void)[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return new Promise<Response>((resolve) => waiting.push(resolve));
  });
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await page.findAll('.range button')[2].trigger('click');
  waiting[1](new Response(JSON.stringify(makeStats({ days: 90 })), { status: 200 }));
  await flushPromises();
  waiting[0](new Response(JSON.stringify(makeStats({ days: 30 })), { status: 200 }));
  await flushPromises();
  expect(page.find('.xax').text()).toContain('90 days ago');
});

test('every chart is an image that says what it shows', async () => {
  serve((days) => makeStats({ days }));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  const labels = page.findAll('[role="img"]').map((c) => c.attributes('aria-label'));
  expect(labels).toEqual([
    'Pull requests per day over 30 days: 3 merged, 1 open, 1 draft, 1 closed unmerged',
    '3 issues one round, 1 more than one',
    'Why runs stop: a check failed 3, not clear enough 1',
    'Time per week with a run going and with something waiting for you: w48 machine 30m · waiting 1d 18h (2 items), w49 machine 1h · waiting 0m (0 items)',
    'Cost per day over 30 days, up to ≈ $8.00 a day',
  ]);
});

test('rework, stops and time per week show their numbers', async () => {
  serve((days) => makeStats({ days }));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.find('.rw .pc').text()).toBe('25%');
  expect(page.findAll('.hb').map((r) => r.text())).toEqual(['a check failed3', 'not clear enough1']);
  expect(page.findAll('.hb-t').map((t) => t.attributes('style'))).toEqual(['width: 100%;', 'width: 33.33333333333333%;']);
  expect(page.findAll('.wk').map((r) => r.text())).toEqual(['w4830m · 1d 18h', 'w491h · 0m']);
  expect(page.findAll('.wk').map((r) => r.attributes('title'))).toEqual(['machine 30m · waiting 1d 18h (2 items)', 'machine 1h · waiting 0m (0 items)']);
});

test('time per week draws each bar on a whole week, not on the longest week', async () => {
  serve((days) => makeStats({ days }));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.findAll('.wk .m').map((b) => b.attributes('style'))).toEqual([`width: ${(0.5 / 168) * 100}%;`, `width: ${(1 / 168) * 100}%;`]);
  expect(page.findAll('.wk .w').map((b) => b.attributes('style'))).toEqual(['width: 25%;', 'width: 0%;']);
  expect(page.find('[aria-label="Time per week"] .foot').text()).toBe('all issues · a full bar is one week');
});

test('time per week draws one bar per week, and a bar that is not zero can be seen', async () => {
  serve((days) => makeStats({ days }));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.findAll('.wk').map((r) => r.findAll('.trk').length)).toEqual([1, 1]);
  expect(page.findAll('.wk .m').map((b) => b.classes('on'))).toEqual([true, true]);
  expect(page.findAll('.wk .w').map((b) => b.classes('on'))).toEqual([true, false]);
});

test('a chart whose data the API does not give is left out', async () => {
  serve((days) => {
    const given: Partial<Stats> = makeStats({ days });
    delete given.timeByWeek;
    delete given.stopsByCause;
    return given as Stats;
  });
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.find('[aria-label="Time per week"]').exists()).toBe(false);
  expect(page.find('[aria-label="Why runs stop"]').exists()).toBe(false);
  expect(page.find('[aria-label="Rework"]').exists()).toBe(true);
});

test('a failed read says so', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"error":"gh failed"}', { status: 502 })));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.find('[role="alert"]').text()).toBe('Could not load the stats: gh failed');
});

test('a failed switch after a good read shows no numbers of the period before', async () => {
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return Promise.resolve(url.endsWith('days=7')
      ? new Response('{"error":"gh failed"}', { status: 502 })
      : new Response(JSON.stringify(makeStats({ days: 30 })), { status: 200 }));
  });
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.find('.tile').exists()).toBe(true);
  await page.findAll('.range button').find((b) => b.text() === '7 days')?.trigger('click');
  await flushPromises();
  expect(page.find('[aria-pressed="true"]').text()).toBe('7 days');
  expect(page.find('[role="alert"]').text()).toBe('Could not load the stats: gh failed');
  expect(page.find('.tile').exists()).toBe(false);
  expect(page.find('[role="img"]').exists()).toBe(false);
});

test('before the first answer, the page shows the loading card', async () => {
  const waiting: ((r: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => waiting.push(resolve)));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.find('[role=status]').text()).toBe('Loading…');
  expect(page.find('.tile').exists()).toBe(false);
  waiting[0](new Response(JSON.stringify(makeStats({ days: 30 })), { status: 200 }));
  await flushPromises();
  expect(page.find('[role=status]').exists()).toBe(false);
  expect(page.find('.tile').exists()).toBe(true);
});

test('while another period loads, the page shows its skeleton and none of the old numbers', async () => {
  const waiting: ((r: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => waiting.push(resolve)));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  waiting[0](new Response(JSON.stringify(makeStats({ days: 30, totals: { ...makeStats().totals, pullRequests: 30 } })), { status: 200 }));
  await flushPromises();
  expect(page.find('[aria-busy="true"]').exists()).toBe(false);
  await page.findAll('.range button').find((b) => b.text() === '90 days')?.trigger('click');
  await flushPromises();
  expect(page.find('.tile').exists()).toBe(false);
  expect(page.find('[role="img"]').exists()).toBe(false);
  expect(page.find('[aria-busy="true"]').find('[role=status]').text()).toBe('Loading…');
  expect(page.findAll('[data-bars] .sk')).toHaveLength(30 * 2);
  waiting[1](new Response(JSON.stringify(makeStats({ days: 90, totals: { ...makeStats().totals, pullRequests: 90 } })), { status: 200 }));
  await flushPromises();
  expect(page.find('.tile .v').text()).toBe('90');
  expect(page.find('[aria-busy="true"]').exists()).toBe(false);
});

test('going back to a loaded period shows its numbers at once, while it is read again', async () => {
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return asked.length < 3
      ? Promise.resolve(new Response(JSON.stringify(makeStats({ totals: { ...makeStats().totals, pullRequests: asked.length === 1 ? 30 : 7 } })), { status: 200 }))
      : new Promise<Response>(() => {});
  });
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  await page.findAll('.range button').find((b) => b.text() === '7 days')?.trigger('click');
  await flushPromises();
  await page.findAll('.range button').find((b) => b.text() === '30 days')?.trigger('click');
  expect(asked).toHaveLength(3);
  expect(page.find('.tile .v').text()).toBe('30');
  expect(page.find('[aria-busy="true"]').exists()).toBe(false);
});

test('a failed period read again shows the skeleton, not the old error', async () => {
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    if (asked.length === 1) return Promise.resolve(new Response('{"error":"gh failed"}', { status: 502 }));
    return new Promise<Response>(() => {});
  });
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  await page.findAll('.range button').find((b) => b.text() === '7 days')?.trigger('click');
  await page.findAll('.range button').find((b) => b.text() === '30 days')?.trigger('click');
  await flushPromises();
  expect(page.find('[role="alert"]').exists()).toBe(false);
  expect(page.find('[aria-busy="true"]').find('[role=status]').text()).toBe('Loading…');
});

test('before the first answer, the tiles and charts are a busy skeleton and the period switch works', async () => {
  vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.find('[aria-busy="true"]').find('[role=status]').text()).toBe('Loading…');
  expect(page.findAll('[data-bars] .sk')).toHaveLength(30 * 2);
  await page.findAll('.range button').find((b) => b.text() === '7 days')?.trigger('click');
  expect(page.find('[aria-pressed="true"]').text()).toBe('7 days');
  expect(page.findAll('[data-bars] .sk')).toHaveLength(7 * 2);
});

test('a second visit shows the kept numbers at once, and says how old they are', async () => {
  // The page's clock is shared and keeps real time while earlier pages stay mounted, so this test reads close to it.
  // A tick can land while the time is set back, and the clock keeps that time until its next tick.
  const NOW = Date.now();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW - 3.5 * 60_000);
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return asked.length === 1 ? Promise.resolve(new Response(JSON.stringify(makeStats({ days: 30 })), { status: 200 })) : new Promise<Response>(() => {});
  });
  const pinia = createPinia();
  mount(StatsPage, { global: { plugins: [pinia] } }).unmount();
  await flushPromises();
  vi.setSystemTime(NOW);
  const page = mount(StatsPage, { global: { plugins: [pinia] } });
  expect(page.find('.tile').exists()).toBe(true);
  await vi.waitFor(() => expect(page.find('.head').text()).toContain('updated 3 min ago'), { timeout: 2000 });
  vi.useRealTimers();
});

test('Reload reads the period chosen with fresh=1, and shows that it reads', async () => {
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return asked.length === 1 ? Promise.resolve(new Response(JSON.stringify(makeStats({ days: 30 })), { status: 200 })) : new Promise<Response>(() => {});
  });
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  await page.find('.head button[aria-label=Reload]').trigger('click');
  expect(asked).toEqual(['/api/stats?days=30', '/api/stats?days=30&fresh=1']);
  expect(page.find('.head [role=status]').text()).toBe('Refreshing…');
  expect(page.find('.tile').exists()).toBe(true);
});

test('each period button says what it shows on hover', async () => {
  serve((days) => makeStats({ days }));
  const page = mount(StatsPage, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(page.findAll('.range button').map((b) => b.attributes('title'))).toEqual(
    page.findAll('.range button').map((b) => `Show the last ${b.text()}`),
  );
});
