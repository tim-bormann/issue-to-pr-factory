import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as lines from '../lib/log-lines.mjs';

const {
  factoryStarted, stopping, finishing, stopped, readPhase, warning, readWarning, check, readCheck, runStarted, readRunStarted,
  sessionStarted, sessionEnded, readSession, step, readStep, longStep, readLongStep, checksFailed, readChecksFailed,
  runEnded, readRunEnd, RUN_ENDS, indented, unindented, requeued, readRequeued, worktreeRemoved, readWorktreeRemoved,
  usageLine, readUsage, waitStarted, readWait,
} = lines;

// One line of each kind, as its writer makes it, and what its reader gets back.
const samples = {
  phase: factoryStarted('for o/r (demo) at abc — polling every 60s, up to 2 at a time'),
  warning: warning('base branch lacks x'),
  check: check({ running: 2, until: '03:40', plan: 'plan 5h 54% · week 92%' }),
  wait: waitStarted('2026-12-05 06:30'),
  started: runStarted(12, 'review', { pr: 40, title: 'Fix the thing' }),
  session: sessionEnded(12, 'gate', '3 turns · 41s'),
  step: step(12, 'gate', 'Read lib/a.mjs'),
  longStep: longStep(12, 'implement', '2m', 'npm test'),
  checksFailed: checksFailed(12),
  end: runEnded(12, 'implement', 'done', 'https://github.com/o/r/pull/41'),
  requeued: requeued(12),
  removed: worktreeRemoved(12),
};
const readers = {
  phase: readPhase, warning: readWarning, check: readCheck, wait: readWait, started: readRunStarted, session: readSession, step: readStep,
  longStep: readLongStep, checksFailed: readChecksFailed, end: readRunEnd, requeued: readRequeued, removed: readWorktreeRemoved,
};

describe('each line kind reads back what its writer made', () => {
  test('the factory phase', () => {
    assert.equal(samples.phase, 'factory started for o/r (demo) at abc — polling every 60s, up to 2 at a time');
    assert.equal(readPhase(samples.phase), 'started');
    assert.equal(stopping(), 'stopping');
    assert.equal(readPhase(stopping()), 'stopping');
    assert.equal(stopped(), 'stopped');
    assert.equal(readPhase(stopped()), 'stopped');
  });

  test('finishing the running work is the stopping phase', () => {
    assert.equal(finishing(2), 'finishing 2 running — Ctrl-C again to kill');
    assert.equal(readPhase(finishing(2)), 'stopping');
  });

  test('a warning', () => {
    assert.equal(samples.warning, 'warning: base branch lacks x');
    assert.equal(readWarning(samples.warning), 'base branch lacks x');
  });

  test('a poll check', () => {
    assert.equal(samples.check, '2 running · usage limit until 03:40 · plan 5h 54% · week 92%');
    assert.deepEqual(readCheck(samples.check), { running: 2, until: '03:40', plan: 'plan 5h 54% · week 92%' });
    assert.equal(check({ running: 0 }), '0 eligible');
    assert.deepEqual(readCheck('0 eligible'), { running: 0, until: null, plan: null });
    assert.deepEqual(readCheck(check({ running: 0, until: '2026-12-05 03:40' })), { running: 0, until: '2026-12-05 03:40', plan: null });
  });

  test('a run that starts', () => {
    assert.equal(samples.started, '#12 review started on PR #40 (Fix the thing)');
    assert.deepEqual(readRunStarted(samples.started), { issue: 12, stage: 'review', pr: 40, title: 'Fix the thing' });
    assert.equal(runStarted(7, 'implement', {}), '#7 implement started');
    assert.deepEqual(readRunStarted('#7 implement started'), { issue: 7, stage: 'implement', pr: null, title: null });
  });

  test('a session that starts and ends', () => {
    assert.equal(sessionStarted(12, 'gate'), '#12 gate session started');
    assert.deepEqual(readSession(sessionStarted(12, 'gate')), { issue: 12, name: 'gate', event: 'started', usage: null });
    assert.equal(samples.session, '#12 gate session ended · 3 turns · 41s');
    assert.deepEqual(readSession(samples.session), { issue: 12, name: 'gate', event: 'ended', usage: '3 turns · 41s' });
    assert.equal(sessionEnded(12, 'gate', ''), '#12 gate session ended');
    assert.deepEqual(readSession('#12 gate session ended'), { issue: 12, name: 'gate', event: 'ended', usage: null });
  });

  test('a step, the factory’s too', () => {
    assert.equal(samples.step, '#12 gate step: Read lib/a.mjs');
    assert.deepEqual(readStep(samples.step), { issue: 12, name: 'gate', text: 'Read lib/a.mjs' });
    assert.deepEqual(readStep(step(3, 'factory', 'running checks')), { issue: 3, name: 'factory', text: 'running checks' });
  });

  test('a step that runs long', () => {
    assert.equal(samples.longStep, '#12 implement · ⏳ 2m on: npm test');
    assert.deepEqual(readLongStep(samples.longStep), { issue: 12, name: 'implement', waited: '2m', step: 'npm test', text: '⏳ 2m on: npm test' });
  });

  test('checks that failed', () => {
    assert.equal(samples.checksFailed, '#12 checks failed, starting a fix session');
    assert.deepEqual(readChecksFailed(samples.checksFailed), { issue: 12 });
  });

  test('a run that ends, with and without a stage or detail', () => {
    assert.equal(samples.end, '#12 implement done: https://github.com/o/r/pull/41');
    assert.deepEqual(readRunEnd(samples.end), { issue: 12, stage: 'implement', word: 'done', end: 'done', detail: 'https://github.com/o/r/pull/41' });
    assert.deepEqual(readRunEnd(runEnded(12, null, 'parked', 'needs the ready label')),
      { issue: 12, stage: null, word: 'parked', end: 'parked', detail: 'needs the ready label' });
    assert.equal(runEnded(12, 'implement', 'stopped at the usage limit'), '#12 implement stopped at the usage limit');
    assert.deepEqual(readRunEnd('#12 implement stopped at the usage limit'),
      { issue: 12, stage: 'implement', word: 'stopped at the usage limit', end: 'parked', detail: null });
    assert.deepEqual(readRunEnd(runEnded(12, 'implement', 'crashed', 'boom')), { issue: 12, stage: 'implement', word: 'crashed', end: 'failed', detail: 'boom' });
  });

  test('every end word reads back with its kind of end', () => {
    for (const [word, end] of Object.entries(RUN_ENDS)) {
      assert.deepEqual(readRunEnd(runEnded(5, 'explore', word, 'x')), { issue: 5, stage: 'explore', word, end, detail: 'x' }, word);
    }
  });

  test('a detail on more lines is indented under the line, and unindented again', () => {
    const line = runEnded(12, 'implement', 'parked', indented('checks failed\nnpm test exited 1'));
    assert.equal(line, '#12 implement parked: checks failed\n          npm test exited 1');
    assert.equal(unindented(line.split('\n')[1]), 'npm test exited 1');
  });

  test('a usage-limit wait', () => {
    assert.equal(samples.wait, 'usage limit reached; waiting until 2026-12-05 06:30');
    assert.deepEqual(readWait(samples.wait), { date: '2026-12-05', time: '06:30' });
  });

  test('a re-queued run and a removed worktree', () => {
    assert.equal(samples.requeued, '#12 re-queued after an interrupted run');
    assert.deepEqual(readRequeued(samples.requeued), { issue: 12 });
    assert.equal(samples.removed, '#12 finished; worktree removed');
    assert.deepEqual(readWorktreeRemoved(samples.removed), { issue: 12 });
  });
});

test('no reader takes a line of another kind', () => {
  for (const [kind, read] of Object.entries(readers)) {
    for (const [other, line] of Object.entries(samples)) {
      if (other !== kind) assert.equal(read(line), null, `${kind} read a ${other} line: ${line}`);
    }
  }
  // Close to a line kind, but not one.
  assert.equal(readRunEnd('#12 could not be parked: gh failed'), null);
  assert.equal(readRunEnd('#12 push failed on GitHub\'s side; trying again in 5 s'), null);
  assert.equal(readRunStarted('#12 implement session started'), null);
  assert.equal(readCheck('3 running jobs'), null);
});

describe('usage', () => {
  test('a session’s usage reads back part by part', () => {
    const text = usageLine({ turns: 3, durationMs: 41_000, tokensIn: 12_000, cachedIn: 9_600, tokensOut: 3_400, costUsd: 0.42, denials: 2 });
    assert.equal(text, '3 turns · 41s · 12k in (80% cached) · 3.4k out · ≈ $0.42 · 2 denied');
    assert.deepEqual(readUsage(text), [
      { kind: 'turns', text: '3 turns', n: 3, word: 'turns' },
      { kind: 'time', text: '41s' },
      { kind: 'in', text: '12k in (80% cached)', count: '12k', tokens: 12_000, cached: 80 },
      { kind: 'out', text: '3.4k out', count: '3.4k', tokens: 3_400 },
      { kind: 'cost', text: '≈ $0.42', usd: 0.42 },
      { kind: 'denied', text: '2 denied', n: 2 },
    ]);
  });

  test('a million in, a minute, one turn and no cache', () => {
    const text = usageLine({ turns: 1, durationMs: 552_000, tokensIn: 1_300_000, tokensOut: 40 });
    assert.equal(text, '1 turn · 9m12s · 1.3M in · 40 out');
    assert.deepEqual(readUsage(text).map((p) => [p.kind, p.tokens ?? p.n ?? p.text]), [['turns', 1], ['time', '9m12s'], ['in', 1_300_000], ['out', 40]]);
    assert.equal(readUsage(text)[2].cached, null);
  });

  test('a local run says so', () => {
    assert.deepEqual(readUsage(usageLine({ turns: 3, tokensIn: 0, tokensOut: 0 }, { local: true })).map((p) => p.kind), ['turns', 'local']);
    assert.deepEqual(readUsage(usageLine({ tokensIn: 5, tokensOut: 2 }, { local: true })).map((p) => p.kind), ['in', 'out', 'local']);
  });

  test('a part of no known kind stays as it is', () => {
    assert.deepEqual(readUsage('something'), [{ kind: 'other', text: 'something' }]);
    assert.deepEqual(readUsage(''), []);
  });
});

test('the terminal, its look and the cockpit hold no regex of their own for a line kind', async () => {
  const { readFileSync } = await import('node:fs');
  // What only a line kind's own grammar says: a reader with a regex holding one of these has its own copy.
  const owned = ['step: ', 'session', 'started', 'eligible', 'running', 'usage limit', 'plan ', 'on PR', 'done', 'parked', 'promoted',
    'crashed', 'failed', 're-queued', 'worktree removed', 'turns?', ' in', ' out', '≈', 'denied', 'local', ' {10}', '[hms]', '⏳', 'warning'];
  for (const file of ['look', 'screen', 'cockpit']) {
    const source = readFileSync(new URL(`../lib/${file}.mjs`, import.meta.url), 'utf8');
    const regexes = [...source.matchAll(/(?<=[(=,[!&|?:]\s*)\/(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\n\\[])+\/[dgimsuy]*/g)].map((m) => m[0]);
    for (const re of regexes) {
      for (const word of owned) assert.ok(!re.includes(word), `lib/${file}.mjs has its own regex ${re} for "${word}"`);
    }
  }
});

test('the factory writes each step text in FACTORY_STEPS, the list the cockpit knows, and the list holds no other', async () => {
  const { readFile } = await import('node:fs/promises');
  // The text argument of each step call: a step written that is not in the list could be one the page does not know.
  const call = /\b(?:step|factoryStep|inTurn)\(([^;]*?)\)/g;
  const written = new Set();
  for (const file of ['run', 'stages']) {
    const src = await readFile(new URL(`../lib/${file}.mjs`, import.meta.url), 'utf8');
    for (const [whole, args] of src.matchAll(call)) {
      const text = whole.startsWith('factoryStep') ? args.split(',').slice(2).join(',') : args.split(',')[0];
      for (const [, quoted] of text.matchAll(/'([^']*)'/g)) {
        assert.ok(lines.FACTORY_STEPS.includes(quoted), `lib/${file}.mjs writes the step "${quoted}", which FACTORY_STEPS does not list`);
        written.add(quoted);
      }
    }
  }
  assert.deepEqual([...written].sort(), [...lines.FACTORY_STEPS].sort());
});

test('the factory times each step under a name in TIMED_STEPS, the list the History page knows, and the list holds no other', async () => {
  const { readFile } = await import('node:fs/promises');
  // The name argument of each timed step (steps.jsonl): one not in the list could be one the History page does not know.
  const call = /\b(?:timed|stepTime|inTurn)\(([^;]*?)\)/g;
  const written = new Set();
  for (const file of ['run', 'stages']) {
    const src = await readFile(new URL(`../lib/${file}.mjs`, import.meta.url), 'utf8');
    for (const [, args] of src.matchAll(call)) {
      for (const [, quoted] of (args.split(',')[1] ?? '').matchAll(/'([^']*)'/g)) {
        assert.ok(lines.TIMED_STEPS.includes(quoted), `lib/${file}.mjs times the step "${quoted}", which TIMED_STEPS does not list`);
        written.add(quoted);
      }
    }
  }
  assert.deepEqual([...written].sort(), [...lines.TIMED_STEPS].sort());
});

test('the factory writes the auto-merge results the History page words from AUTO_MERGE_RESULTS, not its own literals', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../lib/stages.mjs', import.meta.url), 'utf8');
  assert.deepEqual(lines.AUTO_MERGE_RESULTS, { handed: 'handed to auto-merge', off: 'off in the settings' });
  for (const result of Object.values(lines.AUTO_MERGE_RESULTS)) {
    assert.ok(!src.includes(`'${result}'`), `lib/stages.mjs writes "${result}" as its own literal`);
  }
  assert.match(src, /AUTO_MERGE_RESULTS\.handed/);
  assert.match(src, /AUTO_MERGE_RESULTS\.off/);
});

describe('a target in front of the line (one factory, several targets)', () => {
  test('targetLog puts the target in front of each message', () => {
    const out = [];
    const log = lines.targetLog('job-search', (m) => out.push(m));
    log(runStarted(12, 'implement'));
    log(warning('x is off'));
    assert.deepEqual(out, ['job-search #12 implement started', 'job-search warning: x is off']);
  });

  test('each issue line is read as without the target, and keeps it', () => {
    for (const kind of ['started', 'session', 'step', 'longStep', 'checksFailed', 'end', 'requeued', 'removed']) {
      const plain = readers[kind](samples[kind]);
      assert.equal(Object.hasOwn(plain, 'target'), false, kind);
      assert.deepEqual(readers[kind](`job-search ${samples[kind]}`), { ...plain, target: 'job-search' }, kind);
    }
  });

  test('a warning with a target gives its text', () => {
    assert.equal(readWarning('job-search warning: x is off'), 'x is off');
  });

  test('a factory line never has a target', () => {
    for (const kind of ['phase', 'check', 'wait']) assert.equal(readers[kind](`job-search ${samples[kind]}`), null, kind);
  });

  test('a warning that starts with an issue number is not an issue line', () => {
    assert.equal(readRunEnd('warning: #12 implement failed: boom'), null);
  });

  test('readIssueLine gives the target when there is one, the issue and the rest of the whole message', () => {
    assert.deepEqual(lines.readIssueLine('#12 implement parked: x\n  more'), { issue: 12, rest: 'implement parked: x\n  more' });
    assert.deepEqual(lines.readIssueLine('job-search #12 implement started'), { target: 'job-search', issue: 12, rest: 'implement started' });
    for (const other of ['factory started a/b', 'warning: #12 x', 'job-search warning: x', 'could not list issues']) {
      assert.equal(lines.readIssueLine(other), null, other);
    }
  });

  test('readCouldNot reads a could-not line, with or without a target and an issue', () => {
    assert.deepEqual(lines.readCouldNot('could not list issues: gh failed'), { text: 'list issues: gh failed' });
    assert.deepEqual(lines.readCouldNot('job-search could not list issues: x'), { target: 'job-search', text: 'list issues: x' });
    assert.deepEqual(lines.readCouldNot('#12 could not be parked: x'), { issue: 12, text: 'be parked: x' });
    assert.deepEqual(lines.readCouldNot('job-search #12 could not be parked: x'), { target: 'job-search', issue: 12, text: 'be parked: x' });
    for (const other of ['#12 implement parked: The agent could not finish', 'warning: could not x', 'factory started']) {
      assert.equal(lines.readCouldNot(other), null, other);
    }
  });
});
