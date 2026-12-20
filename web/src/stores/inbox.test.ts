import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Answer, call } from '../api';
import { makeInbox, makeQueued, makeReady, makeSetup, makeStopped } from '../components/inbox/fixtures';
import { makeRun } from '../components/live/fixtures';
import { useToasts } from '../composables/useToasts';
import { useCockpitStore } from './cockpit';
import { useInboxStore } from './inbox';

vi.mock('../api', async (actual) => ({ ...(await actual<typeof import('../api')>()), call: vi.fn() }));
const read = vi.mocked(call as (route: 'GET /api/inbox', params: object) => Promise<Answer<'GET /api/inbox'>>);

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  read.mockReset();
  read.mockResolvedValue({ ok: true, answer: makeInbox() });
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

test('load keeps the inbox, and count is what waits, a setup stop once', async () => {
  read.mockResolvedValue({ ok: true, answer: makeInbox({ stopped: [makeStopped({ number: 1 }), makeStopped({ number: 2 })], setup: [makeSetup({ number: 2 })], ready: [makeReady(4)] }) });
  const store = useInboxStore();
  expect(store.count).toBe(0);
  await store.load();
  expect(store.count).toBe(3);
  expect(store.error).toBeNull();
});

test('a failed load keeps the last inbox and the error', async () => {
  read.mockResolvedValueOnce({ ok: true, answer: makeInbox({ ready: [makeReady(4)] }) });
  read.mockResolvedValueOnce({ ok: false, status: 502, error: 'gh failed' });
  const store = useInboxStore();
  await store.load();
  await store.load();
  expect(store.count).toBe(1);
  expect(store.error).toBe('gh failed');
});

test('refresh loads at most every 10 s, and once more at the end of the 10 s when asked in between', async () => {
  const store = useInboxStore();
  store.refresh();
  expect(read).toHaveBeenCalledTimes(1);
  await flushPromises();
  vi.advanceTimersByTime(3000);
  store.refresh();
  store.refresh();
  expect(read).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(6999);
  expect(read).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(read).toHaveBeenCalledTimes(2);
  await flushPromises();
  vi.advanceTimersByTime(20_000);
  expect(read).toHaveBeenCalledTimes(2);
});

/** Item #7 of the target score-pad. */
const SEVEN = { target: 'score-pad', number: 7 };

test('an action runs once while it is under way, shows its outcome and loads the inbox again', async () => {
  const store = useInboxStore();
  let answer: (r: { ok: true }) => void = () => {};
  const action = vi.fn(() => new Promise<{ ok: true }>((resolve) => { answer = resolve; }));
  const first = store.act(SEVEN, action, '#7 retry queued');
  const second = store.act(SEVEN, action, '#7 retry queued');
  expect(action).toHaveBeenCalledTimes(1);
  expect(store.busy).toEqual(['score-pad#7']);
  expect(await second).toBe(false);
  answer({ ok: true });
  expect(await first).toBe(true);
  expect(store.busy).toEqual([]);
  expect(useToasts().toasts.value.at(-1)?.text).toBe('#7 retry queued');
  expect(read).toHaveBeenCalledTimes(1);
});

test('an action on #12 of one target leaves #12 of another free', async () => {
  const store = useInboxStore();
  let answer: (r: { ok: true }) => void = () => {};
  const first = store.act({ target: 'web', number: 12 }, () => new Promise<{ ok: true }>((resolve) => { answer = resolve; }), 'web');
  expect(store.busy).toEqual(['web#12']);
  expect(await store.act({ target: 'api', number: 12 }, async () => ({ ok: true }), 'api')).toBe(true);
  answer({ ok: true });
  expect(await first).toBe(true);
});

test('a refused action shows its error and loads the inbox again', async () => {
  const store = useInboxStore();
  expect(await store.act(SEVEN, async () => ({ ok: false, error: '#7 is not waiting for you' }), 'never shown')).toBe(false);
  expect(useToasts().toasts.value.at(-1)?.text).toBe('#7 is not waiting for you');
  expect(read).toHaveBeenCalledTimes(1);
});

test('only the last started load counts, so an older answer does not bring a handled item back', async () => {
  const answers: ((r: Answer<'GET /api/inbox'>) => void)[] = [];
  read.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
  const store = useInboxStore();
  const older = store.load();
  const newer = store.load();
  answers[1]({ ok: true, answer: makeInbox() });
  await newer;
  answers[0]({ ok: true, answer: makeInbox({ stopped: [makeStopped({ number: 7 })] }) });
  await older;
  expect(store.count).toBe(0);
});

test('an older failed load does not set the error over a newer answer', async () => {
  const answers: ((r: Answer<'GET /api/inbox'>) => void)[] = [];
  read.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
  const store = useInboxStore();
  const older = store.load();
  const newer = store.load();
  answers[1]({ ok: true, answer: makeInbox() });
  await newer;
  answers[0]({ ok: false, status: 502, error: 'gh failed' });
  await older;
  expect(store.error).toBeNull();
});

test('queued leaves out the issues running now, and does not count as waiting for you', async () => {
  read.mockResolvedValue({ ok: true, answer: makeInbox({ queued: [makeQueued(3), makeQueued(1), makeQueued(2)] }) });
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null,
    runs: [makeRun({ issue: 1 }), makeRun({ issue: 2, status: 'done', endedAt: 1, end: 'merged' })] });
  const store = useInboxStore();
  expect(store.queued).toEqual([]);
  await store.load();
  expect(store.queued.map((q) => q.number)).toEqual([3, 2]);
  expect(store.count).toBe(0);
});

test('queued leaves out a pull request whose issue runs now: it shares the issue\'s slot', async () => {
  read.mockResolvedValue({ ok: true, answer: makeInbox({ queued: [makeQueued(9, { stage: 'review', slot: 4 }), makeQueued(5)] }) });
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null,
    runs: [makeRun({ issue: 4 })] });
  const store = useInboxStore();
  await store.load();
  expect(store.queued.map((q) => q.number)).toEqual([5]);
});
