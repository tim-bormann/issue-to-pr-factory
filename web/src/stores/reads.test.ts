import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { makeRun } from '../components/live/fixtures';
import type { CockpitState, Run } from '../types';
import { useCockpitStore } from './cockpit';
import { useReadsStore } from './reads';

const state = (runs: Run[]): CockpitState => ({ repo: 'acme/web', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs });
const good = (answer: string) => vi.fn((fresh: boolean) => Promise.resolve({ ok: true as const, answer: fresh ? `${answer} fresh` : answer }));

beforeEach(() => setActivePinia(createPinia()));

test('a run that ends makes the history on screen read again', async () => {
  const reads = useReadsStore();
  const live = useCockpitStore();
  const list = good('list');
  reads.watch('/api/history', list);
  await reads.read('/api/history', list);
  live.receive(state([makeRun({ issue: 5 })]));
  await flushPromises();
  expect(list).toHaveBeenCalledTimes(1);
  live.receive(state([makeRun({ issue: 5, status: 'done' })]));
  await flushPromises();
  expect(list).toHaveBeenCalledTimes(2);
});

test("a run that ends marks the list and its issue's history out of date, not other issues", async () => {
  const reads = useReadsStore();
  const live = useCockpitStore();
  for (const key of ['/api/history', '/api/history/score-pad/5', '/api/history/score-pad/6']) await reads.read(key, good(key));
  live.receive(state([makeRun({ issue: 5 }), makeRun({ issue: 6 })]));
  await flushPromises();
  live.receive(state([makeRun({ issue: 6 })]));
  await flushPromises();
  expect(reads.entries['/api/history'].stale).toBe(true);
  expect(reads.entries['/api/history/score-pad/5'].stale).toBe(true);
  expect(reads.entries['/api/history/score-pad/6'].stale).toBe(false);
  expect(reads.entries['/api/history/score-pad/5'].data).toBe('/api/history/score-pad/5');
});

test("a run that ends in one target marks that target's history of the issue out of date, not the other's", async () => {
  const reads = useReadsStore();
  const live = useCockpitStore();
  for (const key of ['/api/history/web/5', '/api/history/api/5']) await reads.read(key, good(key));
  live.receive(state([makeRun({ issue: 5, target: 'web' }), makeRun({ issue: 5, target: 'api' })]));
  await flushPromises();
  live.receive(state([makeRun({ issue: 5, target: 'api' })]));
  await flushPromises();
  expect(reads.entries['/api/history/web/5'].stale).toBe(true);
  expect(reads.entries['/api/history/api/5'].stale).toBe(false);
});

test('data not on screen is not read again when a run ends', async () => {
  const reads = useReadsStore();
  const live = useCockpitStore();
  const list = good('list');
  reads.watch('/api/history', list);
  await reads.read('/api/history', list);
  reads.unwatch('/api/history');
  live.receive(state([makeRun({ issue: 5 })]));
  live.receive(state([makeRun({ issue: 5, status: 'failed' })]));
  await flushPromises();
  expect(list).toHaveBeenCalledTimes(1);
});

test('a read clears the out-of-date mark', async () => {
  const reads = useReadsStore();
  reads.invalidate(['/api/history']);
  await reads.read('/api/history', good('list'));
  expect(reads.entries['/api/history'].stale).toBe(false);
});

test('after a run ends, the history on screen is read again with fresh', async () => {
  const reads = useReadsStore();
  const live = useCockpitStore();
  const list = good('list');
  reads.watch('/api/history', list);
  await reads.read('/api/history', list);
  live.receive(state([makeRun({ issue: 5 })]));
  live.receive(state([makeRun({ issue: 5, status: 'done' })]));
  await flushPromises();
  expect(list).toHaveBeenLastCalledWith(true);
});

test('after a run ends while the history is not shown, the next read of it asks for fresh', async () => {
  const reads = useReadsStore();
  const live = useCockpitStore();
  const list = good('list');
  await reads.read('/api/history', list);
  live.receive(state([makeRun({ issue: 5 })]));
  live.receive(state([makeRun({ issue: 5, status: 'done' })]));
  await reads.read('/api/history', list);
  expect(list).toHaveBeenLastCalledWith(true);
});

test('a read of a key that is not out of date does not ask for fresh', async () => {
  const reads = useReadsStore();
  const list = good('list');
  await reads.read('/api/history', list);
  await reads.read('/api/history', list);
  expect(list.mock.calls).toEqual([[false], [false]]);
});

test('a read sent before a run ended does not clear the out-of-date mark', async () => {
  const reads = useReadsStore();
  const live = useCockpitStore();
  let answer: (told: { ok: true; answer: string }) => void = () => {};
  const slow = vi.fn(() => new Promise<{ ok: true; answer: string }>((resolve) => { answer = resolve; }));
  reads.watch('/api/history', slow);
  const pending = reads.read('/api/history', slow);
  reads.unwatch('/api/history');
  live.receive(state([makeRun({ issue: 5 })]));
  live.receive(state([makeRun({ issue: 5, status: 'done' })]));
  answer({ ok: true, answer: 'old list' });
  await pending;
  expect(reads.entries['/api/history'].stale).toBe(true);
  const list = good('list');
  await reads.read('/api/history', list);
  expect(list).toHaveBeenLastCalledWith(true);
});

test('put keeps the data with the time, clears the error, and an older read does not overwrite it', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(5000);
  const reads = useReadsStore();
  let answer: (told: { ok: true; answer: string }) => void = () => {};
  const slow = vi.fn(() => new Promise<{ ok: true; answer: string }>((resolve) => { answer = resolve; }));
  await reads.read('/api/settings', () => Promise.resolve({ ok: false as const, status: 502, error: 'gh failed' }));
  const older = reads.read('/api/settings', slow);
  reads.put('/api/settings', 'changed');
  expect(reads.entries['/api/settings']).toMatchObject({ data: 'changed', at: 5000, error: null, status: null, loading: false });
  answer({ ok: true, answer: 'old' });
  await older;
  expect(reads.entries['/api/settings'].data).toBe('changed');
  vi.useRealTimers();
});

test('only the last started read counts, so an older answer or failure does not overwrite a newer one', async () => {
  const reads = useReadsStore();
  const answers: ((told: { ok: true; answer: string } | { ok: false; status: number; error: string }) => void)[] = [];
  const slow = () => new Promise<{ ok: true; answer: string } | { ok: false; status: number; error: string }>((resolve) => { answers.push(resolve); });
  const older = reads.read('/api/inbox', slow);
  const newer = reads.read('/api/inbox', slow);
  answers[1]({ ok: true, answer: 'new' });
  await newer;
  answers[0]({ ok: false, status: 502, error: 'gh failed' });
  await older;
  expect(reads.entries['/api/inbox']).toMatchObject({ data: 'new', error: null });
});

test('invalidate with every reads a key on screen at most that often, and once more at the end when asked in between', async () => {
  vi.useFakeTimers();
  const reads = useReadsStore();
  const inbox = good('inbox');
  reads.watch('/api/inbox', inbox);
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  expect(inbox).toHaveBeenCalledTimes(1);
  await flushPromises();
  vi.advanceTimersByTime(3000);
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  expect(inbox).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(6999);
  expect(inbox).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(inbox).toHaveBeenCalledTimes(2);
  await flushPromises();
  vi.advanceTimersByTime(20_000);
  expect(inbox).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

test('a read in between counts for every: the late read waits from it, not from the read before', async () => {
  vi.useFakeTimers();
  const reads = useReadsStore();
  const inbox = good('inbox');
  reads.watch('/api/inbox', inbox);
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  vi.advanceTimersByTime(3000);
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  await reads.read('/api/inbox', inbox);
  vi.advanceTimersByTime(1000);
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  vi.advanceTimersByTime(6000);
  expect(inbox).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(2999);
  expect(inbox).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  expect(inbox).toHaveBeenCalledTimes(3);
  vi.useRealTimers();
});

test('a late read of a key no longer on screen is left out, and a later invalidate reads it again', async () => {
  vi.useFakeTimers();
  const reads = useReadsStore();
  const inbox = good('inbox');
  reads.watch('/api/inbox', inbox);
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  reads.unwatch('/api/inbox');
  vi.advanceTimersByTime(10_000);
  expect(inbox).toHaveBeenCalledTimes(1);
  reads.watch('/api/inbox', inbox);
  reads.invalidate(['/api/inbox'], { every: 10_000 });
  expect(inbox).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});
