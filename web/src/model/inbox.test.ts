import { expect, test } from 'vitest';
import { makeInbox, makeReady, makeSetup, makeStopped } from '../components/inbox/fixtures';
import { itemsOf, shown } from './inbox';

const box = makeInbox({
  stopped: [
    makeStopped({ number: 1, at: '2026-12-03T08:00:00Z' }),
    makeStopped({ number: 2, at: '2026-12-03T09:00:00Z' }),
    makeStopped({ number: 3, at: null, label: null }),
  ],
  setup: [makeSetup({ number: 2, at: '2026-12-03T09:00:00Z' })],
  ready: [makeReady(5), makeReady(4)],
});

test('a setup stop shows once, as setup; the newest stop comes first, hand-set labels and ready issues after', () => {
  expect(itemsOf(box).map((i) => [i.kind, i.item.number])).toEqual([['setup', 2], ['stopped', 1], ['stopped', 3], ['ready', 5], ['ready', 4]]);
});

test('no inbox yet has no items', () => {
  expect(itemsOf(null)).toEqual([]);
});

test.each([
  ['all', [2, 1, 3, 5, 4]],
  ['stopped', [1, 3]],
  ['setup', [2]],
  ['ready', [5, 4]],
] as const)('the filter %s keeps only its kind', (filter, numbers) => {
  expect(shown(itemsOf(box), filter).map((i) => i.item.number)).toEqual(numbers);
});

test('a setup stop in one target does not hide a stop of the same number in another', () => {
  const items = itemsOf(makeInbox({
    setup: [makeSetup({ number: 2, target: 'web' })], stopped: [makeStopped({ number: 2, target: 'api' }), makeStopped({ number: 2, target: 'web' })],
  }));
  expect(items.map((i) => [i.kind, i.item.target])).toEqual([['setup', 'web'], ['stopped', 'api']]);
});
