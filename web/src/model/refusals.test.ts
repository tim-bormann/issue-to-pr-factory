import { expect, test } from 'vitest';
import type { Refusal } from '../types';
import { refusalRows } from './refusals';

const refusal = (over: Partial<Refusal> = {}): Refusal =>
  ({ stage: 'review', session: 'review', tool: 'Read', input: '/tmp/x/web.diff', reason: 'Not allowed.', ...over });

test('the same tool and input is one row with its count, in the order first refused', () => {
  const rows = refusalRows([refusal(), refusal({ tool: 'Write' }), refusal(), refusal({ input: '/tmp/x/other' }), refusal()]);
  expect(rows.map((r) => [r.tool, r.input, r.count])).toEqual([['Read', '/tmp/x/web.diff', 3], ['Write', '/tmp/x/web.diff', 1], ['Read', '/tmp/x/other', 1]]);
});

test('a row names each session and each reason once; the stage only where the session is not named like it', () => {
  const [row] = refusalRows([refusal(), refusal(), refusal({ session: 'rework', reason: 'No.' }), refusal({ reason: null })]);
  expect(row.sessions).toEqual(['review session', 'review · rework session']);
  expect(row.reasons).toEqual(['Not allowed.', 'No.']);
});
