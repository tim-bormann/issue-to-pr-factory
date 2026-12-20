import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { makeInbox, makeQueued, makeReady, makeStopped } from '../components/inbox/fixtures';
import InboxCard from '../components/inbox/InboxCard.vue';
import { makeRun, NOW } from '../components/live/fixtures';
import PhoneRunCard from '../components/live/PhoneRunCard.vue';
import { createAppRouter } from '../router';
import { useCockpitStore } from '../stores/cockpit';
import { useInboxStore } from '../stores/inbox';
import type { CockpitState } from '../types';
import LivePhone from './LivePhone.vue';

async function mountPhone(over: Partial<CockpitState> = {}, offline = false) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useCockpitStore();
  store.receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [], ...over });
  if (offline) store.lost();
  const router = createAppRouter(createMemoryHistory());
  await router.push('/live');
  return mount(LivePhone, { global: { plugins: [pinia, router] } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => vi.useRealTimers());

test('two running runs show 2 over running and two cards linking to their run', async () => {
  const phone = await mountPhone({
    runs: [makeRun({ issue: 12 }), makeRun({ issue: 14 }), makeRun({ issue: 3, status: 'done', endedAt: NOW, end: 'merged' })],
  });
  const state = phone.find('[aria-label="Factory state"]');
  expect(state.text()).toContain('All fine');
  const count = state.findAll('[data-count=running] div').map((d) => d.text());
  expect(count).toEqual(['2', 'running']);
  const cards = phone.findAllComponents(PhoneRunCard);
  expect(cards).toHaveLength(2);
  expect(phone.findAll('a.pcard').map((a) => a.attributes('href'))).toEqual(['/run/12', '/run/14']);
});

test('a stopped factory says Halted', async () => {
  const phone = await mountPhone({ phase: 'stopped' });
  expect(phone.find('[aria-label="Factory state"]').text()).toContain('Halted');
  expect(phone.find('[aria-label="Factory state"]').text()).not.toContain('All fine');
});

test('the state card offers Stop factory, and Kill all now while the factory stops', async () => {
  expect((await mountPhone()).find('[aria-label="Factory state"] [data-stop-factory]').text()).toBe('Stop factory');
  expect((await mountPhone({ phase: 'stopping' })).find('[aria-label="Factory state"] [data-kill-all]').text()).toBe('Kill all now');
});

test('offline says Factory offline', async () => {
  const phone = await mountPhone({}, true);
  expect(phone.find('[aria-label="Factory state"]').text()).toContain('Factory offline');
});

test('the poll line and the warnings show in the state card', async () => {
  const phone = await mountPhone({ poll: 'next poll 14:05', warnings: ['disk almost full'] });
  const state = phone.find('[aria-label="Factory state"]');
  expect(state.text()).toContain('next poll 14:05');
  await state.find('[data-warnings]').trigger('click');
  expect(phone.find('[aria-label="Warnings"]').text()).toContain('disk almost full');
});

test('nothing running says Nothing to do.', async () => {
  const phone = await mountPhone();
  expect(phone.find('[aria-label="Running"]').text()).toContain('Nothing to do.');
});

test('the state card counts what waits, and Waits for you shows the first two as compact cards', async () => {
  const phone = await mountPhone();
  useInboxStore().inbox = makeInbox({ stopped: [makeStopped({ number: 1 }), makeStopped({ number: 2 })], ready: [makeReady(5)] });
  await phone.vm.$nextTick();
  expect(phone.findAll('[data-count=waiting] div').map((d) => d.text())).toEqual(['3', 'wait for you']);
  const waits = phone.find('[aria-label="Waits for you"]');
  expect(waits.find('a[href="/inbox"]').text()).toBe('all 3');
  expect(phone.findAllComponents(InboxCard).map((c) => [c.props('entry').item.number, c.props('compact')])).toEqual([[1, true], [2, true]]);
});

test('with nothing waiting, the state card says so and Waits for you says nothing waits', async () => {
  const phone = await mountPhone();
  useInboxStore().inbox = makeInbox();
  await phone.vm.$nextTick();
  expect(phone.find('[aria-label="Factory state"]').text()).toContain('nothing waits for you');
  expect(phone.find('[aria-label="Waits for you"]').text()).toContain('Nothing waits for you.');
});

test('when the inbox never loaded, Live says it could not be read and never that nothing waits', async () => {
  const phone = await mountPhone();
  useInboxStore().error = 'GitHub did not answer';
  await phone.vm.$nextTick();
  const state = phone.find('[aria-label="Factory state"]');
  expect(state.text()).toContain('All fine');
  expect(state.text()).not.toContain('nothing waits for you');
  expect(state.findAll('[data-count=waiting] div').map((d) => d.text())).toEqual(['—', 'wait for you']);
  const waits = phone.find('[aria-label="Waits for you"]');
  expect(waits.find('[role=alert]').text()).toContain('The inbox could not be read.');
  expect(waits.find('[role=alert]').text()).toContain('GitHub did not answer');
  expect(waits.text()).not.toContain('Nothing waits for you.');
  expect(waits.find('a[href="/inbox"]').text()).toBe('all');
});

test('before the inbox is read, Waits for you shows the loading card and the state card claims nothing', async () => {
  const phone = await mountPhone();
  const state = phone.find('[aria-label="Factory state"]');
  expect(state.text()).not.toContain('nothing waits for you');
  expect(state.findAll('[data-count=waiting] div').map((d) => d.text())).toEqual(['—', 'wait for you']);
  const waits = phone.find('[aria-label="Waits for you"]');
  expect(waits.find('[role=status]').text()).toBe('Loading…');
  expect(waits.find('[aria-busy="true"]').findAll('.ic')).toHaveLength(1);
  expect(waits.text()).not.toContain('Nothing waits for you.');
  expect(waits.find('a[href="/inbox"]').text()).toBe('all');
  useInboxStore().inbox = makeInbox();
  await phone.vm.$nextTick();
  expect(waits.find('[role=status]').exists()).toBe(false);
  expect(waits.text()).toContain('Nothing waits for you.');
  expect(state.findAll('[data-count=waiting] div').map((d) => d.text())).toEqual(['0', 'wait for you']);
});

test('while connecting, Live says so in place of its sections, not Nothing to do.', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const router = createAppRouter(createMemoryHistory());
  await router.push('/live');
  const phone = mount(LivePhone, { global: { plugins: [pinia, router] } });
  expect(phone.find('[aria-label="Live"][aria-busy="true"] [role=status] b').text()).toBe('Connecting to the factory…');
  expect(phone.findAll('.ghost')).toHaveLength(2);
  expect(phone.find('[aria-label="Running"]').exists()).toBe(false);
  expect(phone.text()).not.toContain('Nothing to do.');
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [] });
  await phone.vm.$nextTick();
  const running = phone.find('[aria-label="Running"]');
  expect(phone.find('[aria-label="Live"]').exists()).toBe(false);
  expect(running.find('[role=status]').exists()).toBe(false);
  expect(running.text()).toContain('Nothing to do.');
});

test('the warnings button says what it does on hover', async () => {
  const phone = await mountPhone({ warnings: ['disk almost full'] });
  expect(phone.find('[data-warnings]').attributes('title')).toBe('Show or hide the warnings');
});

test('the state card counts the queued issues, a dash until the inbox is read', async () => {
  const phone = await mountPhone();
  const count = () => phone.findAll('[aria-label="Factory state"] [data-count=queued] div').map((d) => d.text());
  expect(count()).toEqual(['—', 'queued']);
  useInboxStore().inbox = makeInbox({ queued: [makeQueued(420), makeQueued(423)] });
  await phone.vm.$nextTick();
  expect(count()).toEqual(['2', 'queued']);
});

test('#12 running in two targets shows two cards, each with its own key', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const phone = await mountPhone({ runs: [makeRun({ issue: 14, target: 'web' })] });
  // Vue finds duplicate keys when it updates a list whose items moved.
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null,
    runs: [makeRun({ issue: 12, target: 'web' }), makeRun({ issue: 12, target: 'api' })] });
  await phone.vm.$nextTick();
  expect(phone.findAllComponents(PhoneRunCard)).toHaveLength(2);
  expect(warn.mock.calls.flat().join('\n')).not.toContain('Duplicate keys');
  warn.mockRestore();
});
