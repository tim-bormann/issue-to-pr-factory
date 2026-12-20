import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { call } from '../api';
import { fakeCall, makeInbox, makeReady, makeSetup, makeStopped, ok, type Routes } from '../components/inbox/fixtures';
import InboxCard from '../components/inbox/InboxCard.vue';
import { createAppRouter } from '../router';
import type { Inbox } from '../types';
import InboxPage from './InboxPage.vue';

vi.mock('../api', async (actual) => ({ ...(await actual<typeof import('../api')>()), call: vi.fn() }));

const INBOX = 'GET /api/inbox';
let routes: Routes;
let callsOf: (route: string) => unknown[][];

// A matchMedia for a window this many pixels wide.
function width(px: number) {
  vi.stubGlobal('matchMedia', (media: string) => {
    const max = /max-width:\s*([\d.]+)px/.exec(media);
    const min = /min-width:\s*([\d.]+)px/.exec(media);
    return { media, matches: (!max || px <= Number(max[1])) && (!min || px >= Number(min[1])), addEventListener() {}, removeEventListener() {} };
  });
}

const BOX = makeInbox({
  stopped: [makeStopped({ number: 1 }), makeStopped({ number: 2, at: '2026-12-03T11:00:00Z' })],
  setup: [makeSetup({ number: 7, at: '2026-12-03T09:00:00Z' })],
  ready: [makeReady(5)],
});

async function mountPage(box: Inbox = BOX) {
  const pinia = createPinia();
  setActivePinia(pinia);
  routes[INBOX] = ok(box);
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const page = mount(InboxPage, { global: { plugins: [pinia, router] } });
  await flushPromises();
  return page;
}

const shown = (page: Awaited<ReturnType<typeof mountPage>>) => page.findAllComponents(InboxCard).map((c) => c.props('entry').item.number);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(Date.parse('2026-12-03T13:00:00Z'));
  routes = { 'GET /api/items/:target/:n/setup-diff': ok({ sha: 'a1b2c3d', files: [], diff: '' }) };
  callsOf = fakeCall(call, routes);
  width(1440);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the page loads the inbox and shows every item, newest first', async () => {
  const page = await mountPage();
  expect(callsOf(INBOX)).toHaveLength(1);
  expect(page.find('h1').text()).toBe('Inbox');
  expect(page.find('.head .dim').text()).toBe('4 wait for you · newest first');
  expect(shown(page)).toEqual([2, 1, 7, 5]);
});

test('the filters show their counts, and each keeps only its kind', async () => {
  const page = await mountPage();
  const filters = () => page.findAll('.filters button');
  expect(filters().map((b) => b.text().replace(/\s+/g, ' '))).toEqual(['All 4', 'Stopped 2', 'Setup 1', 'Ready 1', 'Backlog 0']);
  expect(filters().map((b) => b.attributes('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false']);
  await filters()[1].trigger('click');
  expect(shown(page)).toEqual([2, 1]);
  expect(filters()[1].attributes('aria-pressed')).toBe('true');
  await filters()[2].trigger('click');
  expect(shown(page)).toEqual([7]);
  await filters()[3].trigger('click');
  expect(shown(page)).toEqual([5]);
  await filters()[0].trigger('click');
  expect(shown(page)).toEqual([2, 1, 7, 5]);
});

test('the Backlog filter shows only backlog issues, and All does not show them', async () => {
  const page = await mountPage(makeInbox({ ...BOX, backlog: [makeReady(8), makeReady(9)] }));
  const filters = () => page.findAll('.filters button');
  expect(filters().map((b) => b.text().replace(/\s+/g, ' '))).toEqual(['All 4', 'Stopped 2', 'Setup 1', 'Ready 1', 'Backlog 2']);
  expect(page.find('.head .dim').text()).toBe('4 wait for you · newest first');
  expect(shown(page)).toEqual([2, 1, 7, 5]);
  await filters()[4].trigger('click');
  expect(shown(page)).toEqual([8, 9]);
  expect(page.findAllComponents(InboxCard).map((c) => c.props('entry').kind)).toEqual(['backlog', 'backlog']);
});

test('an empty Backlog filter says so', async () => {
  const page = await mountPage(makeInbox({ ready: [makeReady(5)] }));
  await page.findAll('.filters button')[4].trigger('click');
  expect(page.find('.empty').text()).toContain('No issue is in the backlog.');
});

test('an empty Backlog filter says so when nothing else waits either', async () => {
  const page = await mountPage(makeInbox());
  await page.findAll('.filters button')[4].trigger('click');
  expect(page.find('.empty').text()).toContain('No issue is in the backlog.');
  expect(page.find('.empty').text()).not.toContain('Nothing waits for you.');
});

test('an empty inbox says nothing waits', async () => {
  const page = await mountPage(makeInbox());
  expect(page.findAllComponents(InboxCard)).toHaveLength(0);
  expect(page.find('.empty').text()).toContain('Nothing waits for you.');
  expect(page.find('.empty').text()).toContain('The inbox fills when a run stops or an issue is ready.');
  expect(page.find('.head .dim').exists()).toBe(false);
});

test('a filter that keeps nothing says so and can show all again', async () => {
  const page = await mountPage(makeInbox({ ready: [makeReady(5)] }));
  await page.findAll('.filters button')[1].trigger('click');
  expect(page.find('.empty').text()).toContain('Nothing stopped.');
  await page.find('.empty [data-all]').trigger('click');
  expect(shown(page)).toEqual([5]);
});

test('on a phone, the page has no filters and one column', async () => {
  width(390);
  const page = await mountPage();
  expect(page.find('.filters').exists()).toBe(false);
  expect(page.find('.icols').classes()).toContain('one');
});

test('on a phone, a Backlog toggle shows the backlog and goes back to all', async () => {
  width(390);
  const page = await mountPage(makeInbox({ ...BOX, backlog: [makeReady(8)] }));
  expect(shown(page)).toEqual([2, 1, 7, 5]);
  const toggle = page.find('[data-phone-backlog]');
  expect(toggle.text()).toBe('Backlog 1');
  expect(toggle.attributes('aria-pressed')).toBe('false');
  expect(toggle.attributes('title')).toBe('Show only issues kept for later');
  await toggle.trigger('click');
  expect(shown(page)).toEqual([8]);
  expect(page.findAllComponents(InboxCard).map((c) => c.props('entry').kind)).toEqual(['backlog']);
  expect(page.find('[data-phone-backlog]').attributes('aria-pressed')).toBe('true');
  expect(page.find('[data-phone-backlog]').attributes('title')).toBe('Show every item');
  await page.find('[data-phone-backlog]').trigger('click');
  expect(shown(page)).toEqual([2, 1, 7, 5]);
});

test('an inbox that cannot be read says why', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  routes[INBOX] = () => ({ ok: false, status: 502, error: 'gh failed' });
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const page = mount(InboxPage, { global: { plugins: [pinia, router] } });
  await flushPromises();
  expect(page.find('[role=alert]').text()).toContain('gh failed');
});

test('before the inbox is read, the page shows the loading card and not that nothing waits', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  let answer: (r: { ok: true; answer: Inbox }) => void = () => {};
  routes[INBOX] = () => new Promise((resolve) => { answer = resolve; });
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const page = mount(InboxPage, { global: { plugins: [pinia, router] } });
  await flushPromises();
  const loading = page.find('[role=status]');
  expect(loading.text()).toBe('Loading…');
  expect(page.find('[aria-busy="true"]').find('[role=status]').element).toBe(loading.element);
  expect(page.findAll('.ic .sk').length).toBeGreaterThan(0);
  expect(page.text()).not.toContain('Nothing waits for you.');
  answer({ ok: true, answer: makeInbox() });
  await flushPromises();
  expect(page.find('[role=status]').exists()).toBe(false);
  expect(page.find('.empty').text()).toContain('Nothing waits for you.');
});

test('while the inbox loads, the filters wait for it', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  routes[INBOX] = () => new Promise(() => {});
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const page = mount(InboxPage, { global: { plugins: [pinia, router] } });
  await flushPromises();
  expect(page.findAll('.ic')).toHaveLength(3);
  expect(page.find('[aria-label=Filter]').exists()).toBe(false);
});

test('the filters and Show all say what they keep on hover', async () => {
  const page = await mountPage(makeInbox({ ready: [makeReady(5)] }));
  expect(page.findAll('.filters button').map((b) => b.attributes('title'))).toEqual([
    'Show every item', 'Show only stopped runs', 'Show only setups that wait for approval', 'Show only issues ready to approve',
    'Show only issues kept for later',
  ]);
  await page.findAll('.filters button')[1].trigger('click');
  expect(page.find('.empty [data-all]').attributes('title')).toBe('Show every item');
});
