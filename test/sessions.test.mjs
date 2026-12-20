import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { logPath, issueTotals, readSessions, readLog } from '../lib/sessions.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { issueLog, issueLogs } from '../lib/sessions.mjs';

const result = (extra = {}) => JSON.stringify({ type: 'result', num_turns: 3, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 }, total_cost_usd: 0.25, permission_denials: [], terminal_reason: 'completed', ...extra });
const write = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

test('two sessions written through the module read back as totals and as sessions', () => {
  const logs = join(tempDir('sessions-'), 'logs'), dir = join(logs, 'issue-7');
  const gate = logPath(dir, 1, 'gate', 1000), implement = logPath(dir, 2, 'implement', 2000);
  write(gate, `${result()}\n--- stderr ---\n\n`);
  write(implement, `${result({ num_turns: 10, total_cost_usd: 0.5 })}\n--- stderr ---\n\n`);

  assert.equal(readLog(gate), `${result()}\n--- stderr ---\n\n`);
  const t = issueTotals(dir);
  assert.equal(t.sessions, 2);
  assert.equal(t.usage.turns, 13);
  assert.equal(t.usage.costUsd, 0.75);
  assert.deepEqual(readSessions(logs).map((s) => [s.issue, s.stage, s.at, s.usage.turns]).sort(), [[7, 'gate', 1000, 3], [7, 'implement', 2000, 10]]);
});

test('a log folder as written today still reads', () => {
  const logs = join(tempDir('sessions-old-'), 'logs');
  write(join(logs, 'issue-3', '1795806044592-3-review.json'), result());
  assert.equal(basename(logPath(join(logs, 'issue-3'), 3, 'review', 1795806044592)), '1795806044592-3-review.json');
  assert.equal(issueTotals(join(logs, 'issue-3')).sessions, 1);
  assert.deepEqual(readSessions(logs).map((s) => [s.issue, s.stage, s.at]), [[3, 'review', 1795806044592]]);
});

test('a .json file that is not a session log counts neither in the totals nor in the sessions', () => {
  const logs = join(tempDir('sessions-stray-'), 'logs'), dir = join(logs, 'issue-4');
  write(join(dir, '1000-1-gate.json'), result());
  write(join(dir, 'checks-smoke.json'), result());
  write(join(dir, 'notes.json'), result());
  assert.equal(issueTotals(dir).sessions, 1);
  assert.equal(readSessions(logs).length, 1);
});

test('no folder, or no readable log, has no totals', () => {
  const root = tempDir('sessions-none-');
  assert.equal(issueTotals(join(root, 'missing')), null);
  mkdirSync(join(root, '1-1-gate.json'), { recursive: true }); // named like a log, but a folder
  assert.equal(issueTotals(root), null);
  assert.equal(readLog(join(root, 'missing.json')), null);
});

describe('issueLog', () => {
  const gateResult = (confidence) => result({ structured_output: { confidence, scores: { clarity: 3 } } });
  /** One issue's folder with two runs (seq 1, 2, then 1, 2, 3), an unreadable log and a steps.jsonl with one broken line. */
  function folder() {
    const dir = join(tempDir('issue-log-'), 'issue-7');
    write(logPath(dir, 1, 'gate', 1000), `${gateResult(82)}\n--- stderr ---\n\n`);
    write(logPath(dir, 2, 'implement', 2000), `${result({ num_turns: 10 })}\n--- stderr ---\n\n`);
    write(logPath(dir, 1, 'rework', 5000), result());
    mkdirSync(logPath(dir, 2, 'fix', 6000)); // named like a log, but cannot be read
    write(logPath(dir, 3, 'review', 7000), 'killed before its result');
    write(join(dir, 'steps.jsonl'), [
      JSON.stringify({ step: 'setup', start: '2026-11-01T10:00:00.000Z', ms: 900, ok: true }),
      '{"step": "checks", broken',
      JSON.stringify({ step: 'setup', start: '2026-11-01T11:00:00.000Z', ms: 800, ok: false, stage: 'review' }),
      '',
    ].join('\n'));
    return dir;
  }

  test('lists the sessions in time order with their number, usage and the gate confidence', () => {
    const { sessions } = issueLog(folder());
    assert.deepEqual(sessions.map((s) => [s.name, s.seq, s.at, s.confidence]),
      [['gate', 1, 1000, 82], ['implement', 2, 2000, null], ['rework', 1, 5000, null], ['fix', 2, 6000, null], ['review', 3, 7000, null]]);
    assert.deepEqual(sessions.map((s) => s.usage?.turns ?? null), [3, 10, 3, null, null]);
  });

  test('reads the steps and skips a broken line', () => {
    assert.deepEqual(issueLog(folder()).steps, [
      { step: 'setup', start: '2026-11-01T10:00:00.000Z', ms: 900, ok: true },
      { step: 'setup', start: '2026-11-01T11:00:00.000Z', ms: 800, ok: false, stage: 'review' },
    ]);
  });

  test('keeps the result of an auto-merge step', () => {
    const dir = join(tempDir('issue-log-result-'), 'issue-11');
    const step = { step: 'auto-merge', start: '2026-11-01T10:00:00.000Z', ms: 5, ok: true, result: 'not auto-merged: not simple (moderate)' };
    write(join(dir, 'steps.jsonl'), `${JSON.stringify(step)}\n`);
    assert.deepEqual(issueLog(dir).steps, [step]);
  });

  test('a gate without a confidence, or that did not finish, has none', () => {
    const dir = join(tempDir('issue-log-gate-'), 'issue-8');
    write(logPath(dir, 1, 'gate', 1000), result());
    write(logPath(dir, 1, 'gate', 2000), 'crashed');
    write(logPath(dir, 2, 'implement', 3000), result({ structured_output: { confidence: 90 } })); // not a gate
    assert.deepEqual(issueLog(dir).sessions.map((s) => s.confidence), [null, null, null]);
  });

  test("keeps each session's structured output; null for one without, or that did not finish", () => {
    const dir = join(tempDir('issue-log-output-'), 'issue-11');
    write(logPath(dir, 1, 'explore', 1000), `${result({ structured_output: { writeup: 'Easy.', easy_to_undo: true, small_reach: false } })}\n--- stderr ---\n\n`);
    write(logPath(dir, 2, 'gate', 2000), result());
    write(logPath(dir, 3, 'implement', 3000), 'crashed');
    mkdirSync(logPath(dir, 4, 'fix', 4000)); // named like a log, but cannot be read
    assert.deepEqual(issueLog(dir).sessions.map((s) => s.output),
      [{ writeup: 'Easy.', easy_to_undo: true, small_reach: false }, null, null, null]);
  });

  test('a session that stopped at the usage limit is limited; one whose last limit event lets it go on is not', () => {
    const dir = join(tempDir('issue-log-limit-'), 'issue-10');
    const limit = (status) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status, rateLimitType: 'five_hour', resetsAt: 1_800_000_000 } });
    write(logPath(dir, 1, 'explore', 1000), `${limit('rejected')}\n${result({ is_error: true, result: "You've hit your 5-hour limit" })}\n--- stderr ---\n\n`);
    write(logPath(dir, 1, 'explore', 2000), `${limit('allowed')}\n${result()}\n--- stderr ---\n\n`);
    write(logPath(dir, 1, 'gate', 3000), 'crashed');
    write(logPath(dir, 1, 'implement', 4000), `${limit('rejected')}\n${result()}\n--- stderr ---\n\n`); // went on and finished fine
    mkdirSync(logPath(dir, 2, 'fix', 5000)); // named like a log, but cannot be read
    assert.deepEqual(issueLog(dir).sessions.map((s) => s.limited), [true, false, false, false, false]);
  });

  test("keeps each session's refused tool calls, also without a result; none for an unreadable log", () => {
    const dir = join(tempDir('issue-log-refusals-'), 'issue-12');
    const event = { type: 'system', subtype: 'permission_denied', tool_name: 'Read', tool_use_id: 'r', message: 'Refused.' };
    write(logPath(dir, 1, 'gate', 1000), result({ permission_denials: [{ tool_name: 'Write', tool_use_id: 'w', tool_input: { file_path: '/tmp/a' } }] }));
    write(logPath(dir, 2, 'implement', 2000), `${JSON.stringify(event)}\n--- stderr ---\nkilled\n`);
    mkdirSync(logPath(dir, 3, 'fix', 3000)); // named like a log, but cannot be read
    assert.deepEqual(issueLog(dir).sessions.map((s) => s.refusals),
      [[{ tool: 'Write', input: '/tmp/a', reason: null }], [{ tool: 'Read', input: '', reason: 'Refused.' }], []]);
  });

  test('a folder without steps.jsonl has no steps; no folder has no log', () => {
    const dir = join(tempDir('issue-log-nosteps-'), 'issue-9');
    write(logPath(dir, 1, 'explore', 1000), result());
    assert.deepEqual(issueLog(dir).steps, []);
    assert.equal(issueLog(join(dir, 'missing')), null);
  });

  test('issueLogs gives each issue folder of a logs folder with its log; null without a logs folder', () => {
    const logs = join(tempDir('issue-logs-'), 'logs');
    write(logPath(join(logs, 'issue-3'), 1, 'gate', 1000), result());
    write(join(logs, 'issue-4', 'steps.jsonl'), `${JSON.stringify({ step: 'setup', start: '2026-11-01T10:00:00.000Z', ms: 1, ok: true })}\n`);
    write(join(logs, 'notes.txt'), 'not an issue');
    mkdirSync(join(logs, 'other'));
    const all = issueLogs(logs).sort((a, b) => a.issue - b.issue);
    assert.deepEqual(all.map((l) => [l.issue, l.log.sessions.length, l.log.steps.length]), [[3, 1, 0], [4, 0, 1]]);
    assert.equal(issueLogs(join(logs, 'missing')), null);
  });
});
