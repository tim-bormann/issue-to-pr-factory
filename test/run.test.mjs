import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './fixtures/config.mjs';
import scorePad from './fixtures/web-app-target.mjs';
import { openRun, Park, UsageLimit, transientPush } from '../lib/run.mjs';
import { schemas } from '../lib/prompts.mjs';
import { stopped, reasons, gateQuestions } from '../lib/comments.mjs';
import { fakeWorkspace } from './fakes/workspace.mjs';
import { fakeGh } from './fakes/gh.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { readFileSync } from 'node:fs';
import { timed as timedStep } from '../lib/run.mjs';

const T = '2026-11-01T10:00:00Z', T2 = '2026-11-01T11:00:00Z';
const issue = {
  number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails on an empty ledger', author: 'dennis-brutski', bodyEditedAt: null,
  labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
  comments: [], headRef: null, headRepo: null,
};

// A run on a temp folder whose sessions write claude's stream to their log file, as runAgent does.
function opened(item, sessions, ws = {}) {
  const root = tempDir('run-'), calls = [], logs = [];
  const deps = {
    cfg: { ...config, ...scorePad }, log: (m) => logs.push(m),
    gh: fakeGh(), runSetup: async () => ({ ok: true }), runChecks: async () => ({ ok: true }),
    ws: fakeWorkspace(ws, root),
    runAgent: async (a) => {
      calls.push(a);
      const s = sessions.shift();
      if (!s) throw new Error('unexpected agent call');
      mkdirSync(join(a.logFile, '..'), { recursive: true });
      writeFileSync(a.logFile, `${(s.stream ?? []).join('\n')}\n--- stderr ---\n\n`);
      return s.r;
    },
  };
  const run = openRun(item, 'implement', deps, 4201);
  run.dir = join(root, 'worktree');
  return { run, calls, logs };
}

test('a read-only session that changes the tree parks', async () => {
  const { run } = opened(issue, [{ r: { ok: true, output: { verdict: 'clean', findings: [] }, reason: '' } }], { isClean: async () => false });
  await assert.rejects(run.session('review', { baseSha: 'b' }, schemas.review, { readOnly: true }),
    (e) => e instanceof Park && e.message === reasons.readOnlyChanged('review'));
});

test('a session that hit the usage limit throws UsageLimit', async () => {
  const RESET = 1796223600;
  const stream = [
    JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: RESET, rateLimitType: 'five_hour' } }),
    JSON.stringify({ type: 'result', is_error: true, result: "You've hit your limit" }),
  ];
  const { run, logs } = opened(issue, [{ stream, r: { ok: false, output: null, reason: "You've hit your limit" } }]);
  await assert.rejects(run.session('implement', {}, schemas.work), (e) => e instanceof UsageLimit && e.limit.type === 'five_hour');
  assert.equal(logs[0], '#1 implement session started');
});

test('the prompt gets the expanded 1a answer', async () => {
  const q = gateQuestions([{ question: 'Should the limit count blank lines?', options: ['No, only code lines', 'Yes, every line'], recommended: 0 }]);
  const stop = stopped('implement', reasons.notClear(20, 70, q.text, '', '', undefined, q.coded, ''), 'agent:needs-human');
  const item = { ...issue, comments: [{ author: 'dennis-brutski', body: stop, at: T }, { author: 'dennis-brutski', body: '1a, please', at: T2 }] };
  const { run, calls } = opened(item, [{ r: { ok: true, output: { confidence: 90 }, reason: '' } }]);
  assert.deepEqual(await run.session('gate', { baseSha: 'b' }, schemas.gate, { readOnly: true }), { confidence: 90 });
  assert.match(calls[0].prompt, /^- Should the limit count blank lines\? No, only code lines, please$/m);
});

// verifyAndPush: a failed check gets one fix session, then the brakes and checks again.
describe('run.verifyAndPush after a failed check', () => {
  const failed = { ok: false, failed: 'npm test', output: 'boom' };
  const work = (status = 'complete') => ({ r: { ok: true, output: { status, summary: 'fixed', detail: '' }, reason: '' } });
  const clean = { r: { ok: true, output: { verdict: 'clean', findings: [], test_concerns: [] }, reason: '' } };
  // A run whose checks answer in turn from `results`, and whose head moves after the first session when `commits`.
  function checked(results, sessions, { commits = true } = {}) {
    let sha = 'abc', checkRuns = 0;
    const pushes = [];
    const o = opened(issue, sessions, {
      headInfo: async () => ({ sha }),
      preparePush: async () => ({ sha, reattached: false }),
      push: async (dir, branch, head) => { pushes.push([dir, branch, head]); },
    });
    o.run.deps.runChecks = async (_dir, _cfg, _port, gitDir) => { checkRuns++; o.gitDirs.push(gitDir); return results.shift(); };
    const agent = o.run.deps.runAgent;
    o.run.deps.runAgent = async (a) => { const r = await agent(a); if (commits && a.session === 'fix') sha = 'def'; return r; };
    o.gitDirs = [];
    o.checkRuns = () => checkRuns;
    o.pushes = pushes;
    return o;
  }

  test('starts one fix session, then a review, and pushes', async () => {
    const o = checked([failed, { ok: true }], [work(), clean]);
    const { fixed } = await o.run.verifyAndPush();
    assert.deepEqual(o.calls.map((c) => c.session), ['fix', 'review']);
    assert.equal(fixed.failed, 'npm test');
    assert.equal(fixed.review.verdict, 'clean');
    assert.equal(o.checkRuns(), 2);
    assert.deepEqual(o.gitDirs, [o.run.gitDir, o.run.gitDir]);
    assert.equal(o.run.gitDir, join(o.run.p.clone, '.git'));
    assert.deepEqual(o.pushes, [[o.run.dir, o.run.p.branch, 'def']]);
  });

  test('a second failure parks', async () => {
    const o = checked([failed, failed], [work(), clean]);
    await assert.rejects(o.run.verifyAndPush(), (e) => e instanceof Park && /`npm test` failed when the factory ran the checks/.test(e.message));
    assert.deepEqual(o.calls.map((c) => c.session), ['fix', 'review']);
    assert.equal(o.checkRuns(), 2);
  });

  test('a fix that committed nothing runs the checks once more without a review', async () => {
    const o = checked([failed, { ok: true }], [work()], { commits: false });
    const { fixed } = await o.run.verifyAndPush();
    assert.deepEqual(o.calls.map((c) => c.session), ['fix']);
    assert.equal(fixed.review, null);
    assert.equal(o.checkRuns(), 2);
  });
});

test('transientPush is true for errors on GitHub\'s or the network\'s side, false for the rest', () => {
  const transient = [
    'remote: fatal error in commit_refs_rules\n ! [remote rejected] 866ad00 -> factory/issue-409 (fatal error in commit_refs_rules)',
    'remote: Internal Server Error', 'error: RPC failed; HTTP 500 curl 22', 'The requested URL returned error: 502',
    'The requested URL returned error: 503', 'The requested URL returned error: 504',
    'fatal: the remote end hung up unexpectedly', 'fatal: early EOF',
    "fatal: unable to access 'https://github.com/o/r/': Could not resolve host: github.com",
    'ssh: connect to host github.com port 22: Connection timed out', 'Connection reset by peer',
    "fatal: unable to access 'https://github.com/o/r/': Failed to connect to github.com port 443",
  ];
  for (const m of transient) assert.equal(transientPush(m), true, m);
  assert.equal(transientPush('REMOTE: FATAL ERROR IN commit_refs_rules'), true);
  const real = [
    ' ! [rejected] abc -> factory/issue-1 (non-fast-forward)',
    ' ! [rejected] abc -> factory/issue-1 (fetch first)',
    'remote: error: GH013: Repository rule violations found for refs/heads/factory/issue-1.\n ! [remote rejected] (push declined due to repository rule violations)',
    'remote: error: GH006: Protected branch update failed',
    "fatal: Authentication failed for 'https://github.com/o/r/'",
    'git@github.com: Permission denied (publickey).',
    'The requested URL returned error: 403',
  ];
  for (const m of real) assert.equal(transientPush(m), false, m);
});

test('transientPush does not take an issue number in the branch name for a status code', () => {
  const real = [
    ' ! [rejected] abc -> factory/issue-503 (non-fast-forward)',
    ' ! [rejected] abc -> factory/issue-504 (fetch first)',
    'remote: error: GH013: Repository rule violations found for refs/heads/factory/issue-502.',
    ' ! [remote rejected] abc -> factory/issue-500 (protected branch hook declined)',
  ];
  for (const m of real) assert.equal(transientPush(m), false, m);
  const transient = [
    ' ! [remote rejected] abc -> factory/issue-403 (fatal error in commit_refs_rules)',
    'error: RPC failed; HTTP 502 curl 22 The requested URL returned error: 502',
  ];
  for (const m of transient) assert.equal(transientPush(m), true, m);
});

test('transientPush is false when a permanent kind comes with a transient one', () => {
  assert.equal(transientPush('fatal: the remote end hung up unexpectedly\n ! [rejected] abc -> factory/issue-1 (non-fast-forward)'), false);
  assert.equal(transientPush("fatal: Authentication failed for 'https://github.com/o/r/'\nfatal: early EOF"), false);
});

// verifyAndPush retries a push that GitHub failed on its side: 3 tries, waiting 10 s, then 30 s.
describe('run.verifyAndPush when the push fails', () => {
  const RULES = 'remote: fatal error in commit_refs_rules\n ! [remote rejected] abc -> factory/issue-1 (fatal error in commit_refs_rules)';
  // A run whose pushes throw the given errors in turn, then succeed; its waits are recorded, never slept.
  function pushing(errors) {
    let tries = 0;
    const waits = [];
    const o = opened(issue, [], {
      preparePush: async () => ({ sha: 'abc', reattached: false }),
      push: async () => { tries++; const e = errors.shift(); if (e) throw new Error(e); },
    });
    o.run.deps.sleep = async (ms) => { waits.push(ms); };
    return { ...o, waits, tries: () => tries };
  }
  const retryLines = (logs) => logs.filter((l) => /push failed/.test(l));

  test('a push that fails once on GitHub\'s side waits 10 s and pushes again', async () => {
    const o = pushing([RULES]);
    await o.run.verifyAndPush();
    assert.equal(o.tries(), 2);
    assert.deepEqual(o.waits, [10_000]);
    assert.deepEqual(retryLines(o.logs), ["#1 push failed on GitHub's side; trying again in 10 s"]);
  });

  test('a push that fails 3 times on GitHub\'s side throws, saying it tried 3 times', async () => {
    const o = pushing([RULES, RULES, RULES]);
    await assert.rejects(o.run.verifyAndPush(), (e) => e instanceof Error && e.message === `${RULES} (tried 3 times)`);
    assert.equal(o.tries(), 3);
    assert.deepEqual(o.waits, [10_000, 30_000]);
    assert.deepEqual(retryLines(o.logs), [
      "#1 push failed on GitHub's side; trying again in 10 s", "#1 push failed on GitHub's side; trying again in 30 s",
    ]);
  });

  test('a push rejected as non-fast-forward throws at once, unchanged', async () => {
    const msg = ' ! [rejected] abc -> factory/issue-1 (non-fast-forward)';
    const o = pushing([msg]);
    await assert.rejects(o.run.verifyAndPush(), (e) => e instanceof Error && e.message === msg);
    assert.equal(o.tries(), 1);
    assert.deepEqual(o.waits, []);
    assert.deepEqual(retryLines(o.logs), []);
  });
});

// The item and worktree helpers: each wraps one gh or ws method with the run's target or worktree.
describe('run.verifyAndPush when its target halts', () => {
  const why = 'listWorktrees failed';
  // A run that notes its check runs and pushes.
  function halting(ws = {}) {
    const did = [];
    const o = opened({ ...issue }, [], { push: async () => { did.push('push'); }, ...ws });
    o.run.deps.runChecks = async () => { did.push('checks'); return { ok: true }; };
    return { ...o, did };
  }
  const stops = (run) => assert.rejects(run.verifyAndPush(), (e) => e instanceof Error && e.message === why);

  test('before its checks: starts none and pushes nothing', async () => {
    let asked = 0;
    const { run, did } = halting({ preparePush: async () => { asked++; return { sha: 'abc' }; } });
    await run.board.halt(why);
    await stops(run);
    assert.equal(asked, 0);
    assert.deepEqual(did, []);
  });

  test('while it waits for a check slot: gives the slot up without running the checks', async () => {
    const { run, did } = halting();
    run.deps.checkSlots = async (fn, onWait) => { onWait(); await run.board.halt(why); return fn(); };
    await stops(run);
    assert.deepEqual(did, []);
  });

  test('during its checks: pushes nothing and leaves auto-merge alone', async () => {
    const { run, did } = halting();
    run.deps.runChecks = async () => { did.push('checks'); await run.board.halt(why); return { ok: true }; };
    run.deps.gh.disableAutoMerge = async () => { did.push('auto-merge off'); };
    Object.assign(run.item, { kind: 'pr', autoMerge: true });
    await assert.rejects(run.verifyAndPush({ noAutoMerge: true }), (e) => e instanceof Error && e.message === why);
    assert.deepEqual(did, ['checks']);
  });

  test('while it waits to push again: does not push again', async () => {
    let pushes = 0;
    const { run } = halting({ push: async () => { pushes++; throw new Error('remote: Internal Server Error'); } });
    run.deps.sleep = () => run.board.halt(why);
    await stops(run);
    assert.equal(pushes, 1);
  });
});

describe('run helpers', () => {
  // A run on pull request 7 of issue 3, whose gh and ws methods record their calls.
  function recorded() {
    const calls = [];
    const rec = (name, answer) => async (...args) => { calls.push([name, ...args]); return answer; };
    const gh = fakeGh({ comment: rec('comment'), addLabel: rec('addLabel'), removeLabel: rec('removeLabel'), setDraft: rec('setDraft'), updatePullRequestBody: rec('updatePullRequestBody') });
    const ws = {
      headInfo: rec('headInfo', { sha: 'abc' }), againstBase: rec('againstBase', { sha: 'base' }), mergeBase: rec('mergeBase', 'clean'),
      mergeResolved: rec('mergeResolved', true), isClean: rec('isClean', true), abortMerge: rec('abortMerge'), keepLeftovers: rec('keepLeftovers', null),
    };
    const o = opened({ ...issue, number: 7, kind: 'pr', headRef: 'factory/issue-3' }, [], ws);
    o.run.deps.gh = gh;
    return { run: o.run, calls, logs: o.logs, cfg: o.run.deps.cfg };
  }

  test('say, label, unlabel, setDraft and updateBody act on the run\'s target', async () => {
    const { run, calls, cfg } = recorded();
    await run.say('hello');
    await run.label('agent:done');
    await run.unlabel('agent:review');
    await run.setDraft();
    await run.updateBody('new body');
    assert.deepEqual(calls, [
      ['comment', cfg, 7, 'hello'], ['addLabel', cfg, 7, 'agent:done'], ['removeLabel', cfg, 7, 'agent:review'],
      ['setDraft', cfg, 7, true], ['updatePullRequestBody', cfg, 7, 'new body'],
    ]);
  });

  test('tree asks the workspace about the run\'s worktree', async () => {
    const { run, calls } = recorded();
    run.dir = '/w/issue-3';
    assert.deepEqual(await run.tree.head(), { sha: 'abc' });
    assert.deepEqual(await run.tree.againstBase(), { sha: 'base' });
    await run.tree.againstBase({ local: true });
    assert.equal(await run.tree.mergeBase(), 'clean');
    assert.equal(await run.tree.mergeResolved(), true);
    assert.equal(await run.tree.isClean(), true);
    await run.tree.abortMerge();
    assert.equal(await run.tree.keepLeftovers(), null);
    assert.deepEqual(calls, [
      ['headInfo', '/w/issue-3'], ['againstBase', '/w/issue-3', undefined], ['againstBase', '/w/issue-3', { local: true }],
      ['mergeBase', '/w/issue-3'], ['mergeResolved', '/w/issue-3'], ['isClean', '/w/issue-3'], ['abortMerge', '/w/issue-3'], ['keepLeftovers', '/w/issue-3'],
    ]);
  });

  test('step logs a factory step for the issue', () => {
    const { run, logs } = recorded();
    run.step('push');
    assert.deepEqual(logs, ['#3 factory step: push']);
  });

  test('park throws Park with the reason', () => {
    const { run } = recorded();
    assert.throws(() => run.park('needs you'), (e) => e instanceof Park && e.message === 'needs you');
  });
});

test('a run gives its stages gh, cfg, log, the branch and the log folder as plain fields', () => {
  const { run, logs } = opened(issue, []);
  assert.equal(run.gh, run.deps.gh);
  assert.equal(run.cfg, run.deps.cfg);
  assert.equal(run.branch, 'factory/issue-1');
  assert.equal(run.logs, run.p.logs);
  run.log('hello');
  assert.deepEqual(logs, ['hello']);
});

test('timed writes the stage it is given on its step in steps.jsonl, and none when not given', async () => {
  const logs = tempDir('timed-');
  await timedStep(logs, 'setup', async () => ({ ok: true }), undefined, { stage: 'review' });
  await timedStep(logs, 'checks', async () => ({ ok: false }));
  const [setup, checks] = readFileSync(join(logs, 'steps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual([setup.step, setup.ok, setup.stage], ['setup', true, 'review']);
  assert.equal(typeof setup.ms, 'number');
  assert.ok(!Number.isNaN(Date.parse(setup.start)));
  assert.deepEqual([checks.step, checks.ok, 'stage' in checks], ['checks', false, false]);
});
