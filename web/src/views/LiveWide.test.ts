import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeInbox, makeQueued, makeReady, makeStopped } from '../components/inbox/fixtures';
import InboxCard from '../components/inbox/InboxCard.vue';
import { makeRun, NOW } from '../components/live/fixtures';
import RunCard from '../components/live/RunCard.vue';
import { makeStats } from '../components/stats/fixtures';
import { useCockpitStore } from '../stores/cockpit';
import { useInboxStore } from '../stores/inbox';
import { useReadsStore } from '../stores/reads';
import type { Run } from '../types';
import LiveWide from './LiveWide.vue';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router';

function mountWide(runs: Run[]) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs });
  return mount(LiveWide, { global: { plugins: [pinia, createAppRouter(createMemoryHistory())] } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  // The wide page reads the settings for the idle limit; no factory answers here.
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('three running runs show as three cards, oldest first', () => {
  const wide = mountWide([
    makeRun({ issue: 3, startedAt: NOW - 1000 }),
    makeRun({ issue: 1, startedAt: NOW - 9000 }),
    makeRun({ issue: 9, status: 'done', endedAt: NOW, end: 'merged' }),
    makeRun({ issue: 2, startedAt: NOW - 5000 }),
  ]);
  const cards = wide.findAllComponents(RunCard);
  expect(cards).toHaveLength(3);
  expect(cards.map((c) => c.props('run').issue)).toEqual([1, 2, 3]);
  expect(wide.find('.runs').exists()).toBe(true);
  expect(wide.find('.sec-h').text()).toBe('Running3 running');
});

test('nothing running says Nothing to do.', () => {
  const wide = mountWide([]);
  expect(wide.findAllComponents(RunCard)).toHaveLength(0);
  expect(wide.text()).toContain('Nothing to do.');
});

test('Waits for you shows every inbox item as a compact card, with the count', async () => {
  const wide = mountWide([]);
  useInboxStore().inbox = makeInbox({ stopped: [makeStopped({ number: 1 })], ready: [makeReady(5)] });
  await wide.vm.$nextTick();
  const waits = wide.find('[aria-label="Waits for you"]');
  expect(waits.find('.sec-h').text()).toBe('Waits for you2');
  const cards = wide.findAllComponents(InboxCard);
  expect(cards.map((c) => [c.props('entry').item.number, c.props('compact')])).toEqual([[1, true], [5, true]]);
});

test('Waits for you with nothing in the inbox says nothing waits', async () => {
  const wide = mountWide([]);
  useInboxStore().inbox = makeInbox();
  await wide.vm.$nextTick();
  expect(wide.find('[aria-label="Waits for you"]').text()).toContain('Nothing waits for you.');
});

test('before the inbox is read, Waits for you shows the loading card, not that nothing waits', async () => {
  const wide = mountWide([]);
  const waits = wide.find('[aria-label="Waits for you"]');
  expect(waits.find('[role=status]').text()).toBe('Loading…');
  expect(waits.find('[aria-busy="true"]').findAll('.ic')).toHaveLength(1);
  expect(waits.text()).not.toContain('Nothing waits for you.');
  useInboxStore().inbox = makeInbox();
  await wide.vm.$nextTick();
  expect(waits.find('[role=status]').exists()).toBe(false);
  expect(waits.text()).toContain('Nothing waits for you.');
});

test('while connecting, Live says so in place of its sections, not Nothing to do.', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const wide = mount(LiveWide, { global: { plugins: [pinia, createAppRouter(createMemoryHistory())] } });
  expect(wide.find('[aria-label="Live"][aria-busy="true"] [role=status] b').text()).toBe('Connecting to the factory…');
  expect(wide.findAll('.ghost')).toHaveLength(4);
  expect(wide.find('[aria-label="Running"]').exists()).toBe(false);
  expect(wide.text()).not.toContain('Nothing to do.');
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [] });
  await wide.vm.$nextTick();
  const running = wide.find('[aria-label="Running"]');
  expect(wide.find('[aria-label="Live"]').exists()).toBe(false);
  expect(running.find('[role=status]').exists()).toBe(false);
  expect(running.text()).toContain('Nothing to do.');
});

test('Waits for you says the inbox could not be read when it never loaded, not that nothing waits', async () => {
  const wide = mountWide([]);
  useInboxStore().error = 'GitHub did not answer';
  await wide.vm.$nextTick();
  const waits = wide.find('[aria-label="Waits for you"]');
  expect(waits.find('[role=alert]').text()).toContain('The inbox could not be read.');
  expect(waits.find('[role=alert]').text()).toContain('GitHub did not answer');
  expect(waits.text()).not.toContain('Nothing waits for you.');
  expect(waits.find('.badge').exists()).toBe(false);
});

test('the wide page reads the settings for the idle limit on every card', async () => {
  const urls: string[] = [];
  const answer = {
    settings: [{ key: 'sessionIdleMin', value: 25, source: 'default', editable: true, applies: 'now', fileValue: 25 }],
    restartNeeded: [],
  };
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
  });
  const wide = mountWide([makeRun({ issue: 1 }), makeRun({ issue: 2 })]);
  await flushPromises();
  expect(urls).toEqual(['/api/settings']);
  expect(wide.findAll('[data-idle-limit]').map((x) => x.text())).toEqual(['of 25:00 idle limit', 'of 25:00 idle limit']);
});

let asked: string[];

// The settings the wide page reads for the idle limit, answered apart from the stats.
const SETTINGS = {
  settings: [{ key: 'sessionIdleMin', value: 25, source: 'default', editable: true, applies: 'now', fileValue: 25 }],
  restartNeeded: [],
};

/** A window this many pixels wide, whose stats read answers 30 days of stats. */
function widthWithStats(px: number) {
  vi.useRealTimers();
  asked = [];
  vi.stubGlobal('matchMedia', (media: string) => {
    const min = /min-width:\s*([\d.]+)px/.exec(media);
    return { media, matches: !min || px >= Number(min[1]), addEventListener() {}, removeEventListener() {} };
  });
  vi.stubGlobal('fetch', (url: string) => {
    if (url === '/api/settings') return Promise.resolve(new Response(JSON.stringify(SETTINGS), { status: 200 }));
    asked.push(url);
    return Promise.resolve(new Response(JSON.stringify(makeStats({ days: 30 })), { status: 200 }));
  });
}

function mountBig() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [] });
  return mount(LiveWide, { global: { plugins: [pinia], stubs: { RouterLink: RouterLinkStub } } });
}

test('at 3200 pixels and up, Live shows the last 30 days: tiles and two charts', async () => {
  widthWithStats(3840);
  const wide = mountBig();
  await flushPromises();
  expect(asked).toEqual(['/api/stats?days=30']);
  const last = wide.find('[aria-label="Last 30 days"]');
  expect(last.find('h2').text()).toBe('Last 30 days');
  expect(last.findComponent(RouterLinkStub).props('to')).toBe('/stats');
  expect(last.findAll('.tile')).toHaveLength(5);
  expect(last.findAll('[role="img"]').map((c) => c.attributes('aria-label'))).toEqual([
    'Pull requests per day over 30 days: 3 merged, 1 open, 1 draft, 1 closed unmerged',
    'Cost per day over 30 days, up to ≈ $8.00 a day',
  ]);
});

test('under 3200 pixels, Live reads no stats', async () => {
  widthWithStats(2560);
  const wide = mountBig();
  await flushPromises();
  expect(asked).toEqual([]);
  expect(wide.find('[aria-label="Last 30 days"]').exists()).toBe(false);
});

test('at 3200 pixels and up, the stats are read again every 5 minutes until Live closes', async () => {
  widthWithStats(3840);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const wide = mountBig();
  await flushPromises();
  expect(asked).toEqual(['/api/stats?days=30']);
  vi.advanceTimersByTime(5 * 60_000);
  await flushPromises();
  expect(asked).toHaveLength(2);
  wide.unmount();
  vi.advanceTimersByTime(15 * 60_000);
  expect(asked).toHaveLength(2);
});

test('the 30 days are kept where the Stats page reads them, and read again every 5 minutes without fresh', async () => {
  widthWithStats(3840);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const wide = mountBig();
  await flushPromises();
  expect(useReadsStore().entries['/api/stats?days=30'].data).toEqual(makeStats({ days: 30 }));
  vi.advanceTimersByTime(5 * 60_000);
  await flushPromises();
  expect(asked).toEqual(['/api/stats?days=30', '/api/stats?days=30']);
  wide.unmount();
});

test('a failed stats read is tried again on the next tick', async () => {
  widthWithStats(3840);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let fail = true;
  vi.stubGlobal('fetch', (url: string) => {
    if (url === '/api/settings') return Promise.resolve(new Response(JSON.stringify(SETTINGS), { status: 200 }));
    asked.push(url);
    return Promise.resolve(fail
      ? new Response('{"error":"gh failed"}', { status: 502 })
      : new Response(JSON.stringify(makeStats({ days: 30 })), { status: 200 }));
  });
  const wide = mountBig();
  await flushPromises();
  expect(wide.find('[aria-label="Last 30 days"]').exists()).toBe(false);
  fail = false;
  vi.advanceTimersByTime(5 * 60_000);
  await flushPromises();
  expect(wide.find('[aria-label="Last 30 days"]').exists()).toBe(true);
  wide.unmount();
});

test('the queue shows in the rail only, so Live has no Next up and starts its side with Waits for you', async () => {
  const wide = mountWide([]);
  useInboxStore().inbox = makeInbox({ queued: [makeQueued(420), makeQueued(423, { waitsFor: ['#420'] })], ready: [makeReady(5)] });
  await wide.vm.$nextTick();
  expect(wide.find('[aria-label="Next up"]').exists()).toBe(false);
  expect(wide.find('.side section').attributes('aria-label')).toBe('Waits for you');
  expect(wide.text()).not.toContain('waits for #420');
});

test('nothing running with a queue says how many wait for the next poll', async () => {
  const wide = mountWide([]);
  useInboxStore().inbox = makeInbox({ queued: [makeQueued(420), makeQueued(423)] });
  await wide.vm.$nextTick();
  expect(wide.text()).toContain('Nothing running.');
  expect(wide.text()).toContain('2 issues wait for the next poll.');
  expect(wide.text()).not.toContain('Nothing to do.');
});

test('#12 running in two targets shows two cards, each with its own key', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const wide = mountWide([makeRun({ issue: 14, target: 'web', startedAt: NOW - 9000 })]);
  // Vue finds duplicate keys when it updates a list whose items moved.
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null,
    runs: [makeRun({ issue: 12, target: 'web', startedAt: NOW - 9000 }), makeRun({ issue: 12, target: 'api', startedAt: NOW - 1000 })] });
  await flushPromises();
  expect(wide.findAllComponents(RunCard).map((c) => c.props('run').target)).toEqual(['web', 'api']);
  expect(warn.mock.calls.flat().join('\n')).not.toContain('Duplicate keys');
  warn.mockRestore();
});
