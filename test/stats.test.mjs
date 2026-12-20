import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { stopLabel, formatPullRequests, formatStops, paintStats, runStats, countAutoMerges, formatAutoMerges, groupAgentUse, formatAgentUse, agentUseSection, countReviewLoad, formatReviewLoad, countGate, formatGate } from '../stats.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { autoMerged, autoMergeFailed, stopped, reasons, rework } from '../lib/comments.mjs';
import { count } from '../lib/usage.mjs';
import { readSessions } from '../lib/sessions.mjs';
import { tempDir } from './fakes/tmp.mjs';

describe('counts and stop reasons', () => {
  // One real reason per label, as lib/stages.mjs and lib/loop.mjs write them.
  const stopped = (reason, stage = 'implement') => `🏭 **Factory stopped (${stage}).**\n\n${reason}\n\nRemove the \`agent:needs-human\` label to try again.`;
  const notStarted = (reason) => `🏭 **Factory did not start.**\n\nThe ${reason}. Check it, then remove the \`agent:needs-human\` label to approve it again.`;
  const REAL = [
    [stopped('This issue is not clear enough to build without guessing (confidence 40 of 100, needs 70).\n\nQuestions:\n- Which?\n\nAnswer in a comment, then remove the label.'), 'not clear enough'],
    [stopped('This needs your decision: it is not clearly easy to undo and small in reach. To build it anyway, replace `agent:explore` with `agent:implement`.', 'explore'), 'needs a decision (explore)'],
    [stopped('`npm test` failed when the factory ran the checks:\n\n```\nnot ok 1\n```'), 'a check failed'],
    [stopped("A held-out check failed: `node --test held/`. Its output is in the factory's terminal, not here, so agents do not learn the held-out tests."), 'a held-out check failed'],
    [stopped('`npm ci` failed in the worktree (setup):\n```\nerr\n```'), 'setup failed'],
    [stopped('The pull request https://github.com/dennis-brutski/demo/pull/3 is a draft because it touches protected files:\n- package.json'), 'protected files (draft)'],
    [stopped('The rework was pushed, but it touches protected files, so the pull request is now a draft:\n- package.json', 'review'), 'protected files (draft)'],
    [stopped('The branch changes CI workflow files, so the factory did not push it. Read the change and push it yourself if it is right:\n- .github/workflows/ci.yml'), 'workflow files'],
    [notStarted('issue text was edited after it was approved'), 'edited after approval'],
    [notStarted('issue title was changed after it was approved'), 'edited after approval'],
    [stopped('The agent could not finish:\n\nMissing a fixture.'), 'agent could not finish'],
    [stopped('The agent could not fix the review findings:\n\nNo.'), 'agent could not finish'],
    [stopped('The agent produced no changes.'), 'no changes'],
    [stopped('The implement step failed: timed out after 45 min'), 'timed out / max turns / usage limit'],
    [stopped('The implement step failed: the agent session stopped: max_turns'), 'timed out / max turns / usage limit'],
    [stopped("The gate step failed: the agent session failed: You've hit your usage limit"), 'timed out / max turns / usage limit'],
    [stopped('The worktree has uncommitted changes, probably from a run that was killed. Commit or discard them in `runs/demo/worktrees/issue-1`, then remove the label.'), 'worktree dirty'],
    [stopped('The branch `factory/issue-1` conflicts with the latest `master`. Merge it by hand in `runs/demo/worktrees/issue-1`, then remove the label.'), 'conflicts with base'],
    [stopped('The factory hit an error: gh api failed'), 'factory error'],
  ];

  test('stopLabel maps each known stop reason to its short label', () => {
    for (const [body, label] of REAL) assert.equal(stopLabel(body), label, body);
  });

  test('stopLabel shows an unknown reason by its first 60 characters', () => {
    const reason = 'Something entirely new happened here, and it is described in a long sentence.';
    assert.equal(stopLabel(stopped(reason)), `other: ${reason.slice(0, 60)}`);
  });

  test('formatPullRequests prints the counts after the section name', () => {
    assert.equal(formatPullRequests({ opened: 3, merged: 1, closedUnmerged: 1, open: 1 }), 'pull requests   3 opened · 1 merged · 1 closed unmerged · 1 open');
  });

  test('formatStops prints the stops most first, under the section name', () => {
    assert.equal(formatStops([['a check failed', 12], ['no changes', 3]]), [
      'stops',
      '    12  a check failed',
      '     3  no changes',
      '  (agent:needs-human comments, by first line of the reason)',
    ].join('\n'));
    assert.equal(formatStops([]), 'stops           none');
  });
});

// stats.mjs with no target: every target in targets/, one after another.
function root(targets) {
  const r = tempDir('factory-stats-all-');
  mkdirSync(join(r, 'targets'));
  for (const [name, repo] of Object.entries(targets)) {
    writeFileSync(join(r, 'targets', `${name}.mjs`), `export default ${JSON.stringify({ repo, owner: 'me', baseBranch: 'main' })};\n`);
  }
  return r;
}
const fakeGh = (failing = []) => {
  const calls = [];
  const answer = (list) => async (cfg) => {
    calls.push(cfg.repo);
    if (failing.includes(cfg.repo)) throw new Error('gh cannot reach the repo');
    return list;
  };
  return { calls, listAllPullRequests: answer([]), listAllIssueComments: answer([]) };
};
async function stats(r, args, gh) {
  const lines = [];
  const ok = await runStats(args, { factoryRoot: r, gh, log: (s) => lines.push(s) });
  return { ok, out: stripVTControlCharacters(lines.join('\n')) };
}

test('no target prints every target under its own heading, in name order, one blank line apart', async () => {
  const r = root({ zeta: 'me/zeta-repo', alpha: 'me/alpha-repo' });
  const { ok, out } = await stats(r, [], fakeGh());
  assert.equal(ok, true);
  const a = out.indexOf('me/alpha-repo\n'), z = out.indexOf('me/zeta-repo\n');
  assert.ok(a === 0 && z > a, out);
  assert.match(out, /no session logs yet\n\nme\/zeta-repo\n/);
  assert.equal(out.match(/opened/g).length, 2);
});

test('--since applies to every target', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const { out } = await stats(r, ['--since', '2026-11-01'], fakeGh());
  assert.match(out, /^me\/one since 2026-11-01\n/m);
  assert.match(out, /^me\/two since 2026-11-01\n/m);
});

test('one target failing still prints the others and reports failure', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const { ok, out } = await stats(r, [], fakeGh(['me/one']));
  assert.equal(ok, false);
  assert.match(out, /^one: could not read stats: gh cannot reach the repo$/m);
  assert.match(out, /^me\/two\n/m);
  assert.match(out, /opened/);
});

test('a target whose settings do not load is reported, the others still print', async () => {
  const r = root({ one: 'me/one' });
  writeFileSync(join(r, 'targets', 'broken.mjs'), 'export default { repo: "x/y" };\n');
  const { ok, out } = await stats(r, [], fakeGh());
  assert.equal(ok, false);
  assert.match(out, /^broken: could not read stats: target broken: repo and baseBranch are required$/m);
  assert.match(out, /^me\/one\n/m);
});

test('with a target only that target prints', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const gh = fakeGh();
  const { ok, out } = await stats(r, ['two'], gh);
  assert.equal(ok, true);
  assert.match(out, /^me\/two\n/);
  assert.deepEqual([...new Set(gh.calls)], ['me/two']);
});

test('--current prints only the target of the folder\'s remote, with --since too', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const gh = fakeGh();
  const lines = [];
  const ok = await runStats(['--current', '--since', '2026-11-01'], { factoryRoot: r, gh, remote: async () => 'git@github.com:me/two.git', log: (s) => lines.push(s) });
  assert.equal(ok, true);
  assert.match(stripVTControlCharacters(lines.join('\n')), /^me\/two since 2026-11-01\n/);
  assert.deepEqual([...new Set(gh.calls)], ['me/two']);
});

test('--current outside a target is an error', async () => {
  const r = root({ one: 'me/one' });
  await assert.rejects(runStats(['--current'], { factoryRoot: r, gh: fakeGh(), remote: async () => '', log: () => {} }),
    /this folder is not a target/);
});

test('a named target that fails prints its line and reports failure', async () => {
  const r = root({ one: 'me/one' });
  const { ok, out } = await stats(r, ['one'], fakeGh(['me/one']));
  assert.equal(ok, false);
  assert.equal(out, 'one: could not read stats: gh cannot reach the repo');
});

test('a target prints its sections in order, one blank line apart', async () => {
  const r = root({ one: 'me/one' });
  const { out } = await stats(r, ['one'], fakeGh());
  assert.equal(out, [
    'me/one',
    '',
    'pull requests   0 opened · 0 merged · 0 closed unmerged · 0 open',
    '                auto-merged 0 · reverted 0',
    '',
    'review          - reworks or stops per merged PR · median - to merge',
    '',
    'gate',
    '  confidence  clean  reworked  unmerged',
    '       70–79      0         0         0',
    '       80–89      0         0         0',
    '         90+      0         0         0',
    '       other      0         0         0',
    '  not clear enough stops: 0',
    '  (clean: merged without rework · reworked: merged after rework · unmerged: closed unmerged)',
    '',
    'stops           none',
    '',
    'agent use       no session logs yet',
  ].join('\n'));
});

test('paintStats makes headings bold and notes in brackets dim, and leaves other lines alone', () => {
  const { FORCE_COLOR, NO_COLOR } = process.env;
  process.env.FORCE_COLOR = '1';
  delete process.env.NO_COLOR;
  try {
    const out = paintStats('me/one since 2026-11-01\n\nreview          1.0 per PR\ngate\n       70–79      0\n  (clean: merged)', process.stdout);
    assert.deepEqual(out.split('\n'), [
      '\x1b[1mme/one since 2026-11-01\x1b[22m',
      '',
      '\x1b[1mreview\x1b[22m          1.0 per PR',
      '\x1b[1mgate\x1b[22m',
      '       70–79      0',
      '\x1b[2m  (clean: merged)\x1b[22m',
    ]);
  } finally {
    if (FORCE_COLOR === undefined) delete process.env.FORCE_COLOR; else process.env.FORCE_COLOR = FORCE_COLOR;
    if (NO_COLOR !== undefined) process.env.NO_COLOR = NO_COLOR;
  }
});

test('no targets at all is an error', async () => {
  await assert.rejects(runStats([], { factoryRoot: root({}), gh: fakeGh(), log: () => {} }), /no targets/);
});

// npm run stats: how many pull requests were handed to auto-merge, and how many of those were reverted.
const cfg = { repo: 'dennis-brutski/demo', owner: 'dennis-brutski' };
const url = (n) => `https://github.com/dennis-brutski/demo/pull/${n}`;
const c = (body, extra = {}) => ({ author: 'dennis-brutski', body, at: '2026-11-10T10:00:00Z', ...extra });
const handed = (n, extra) => c(autoMerged(url(n), { reviewed: 'clean', lines: 12 }), extra);
// GitHub's revert button opens a pull request titled Revert "<title>".
const pr = (number, title, merged, extra = {}) => ({ number, title, repo: 'dennis-brutski/demo', merged, author: 'dennis-brutski', ...extra });

test('countAutoMerges counts the owner\'s Auto-merge comments and the merged reverts of those pull requests', () => {
  const comments = [
    handed(10), handed(11), handed(12),
    c(autoMergeFailed(url(13), 'not allowed')), // never handed over
    handed(14, { author: 'mallory' }), // not the owner
    c(`🏭 Pull request: ${url(15)}`),
  ];
  const prs = [
    pr(10, 'Fix undo', true), pr(11, 'Add redo', true), pr(12, 'Show score', true), pr(14, 'Rename it', true),
    pr(20, 'Revert "Fix undo"', true), // reverted
    pr(21, 'Revert "Add redo"', false), // revert opened, not merged
    pr(22, 'Revert "Rename it"', true), // revert of a pull request not counted
    pr(23, 'Revert "Show score"', true, { repo: 'mallory/demo' }), // a fork
    pr(24, 'Revert "Fix undo" again', true), // not the revert title
  ];
  assert.deepEqual(countAutoMerges(comments, prs, cfg), { autoMerged: 3, reverted: 1 });
});

test('countAutoMerges with since leaves out older Auto-merge comments', () => {
  const comments = [handed(10, { at: '2026-11-01T10:00:00Z' }), handed(11, { at: '2026-11-02T00:00:00Z' })];
  const prs = [pr(10, 'Fix undo', true), pr(11, 'Add redo', true), pr(20, 'Revert "Fix undo"', true)];
  assert.deepEqual(countAutoMerges(comments, prs, cfg, '2026-11-02'), { autoMerged: 1, reverted: 0 });
});

test('formatAutoMerges prints one line', () => {
  assert.equal(formatAutoMerges({ autoMerged: 3, reverted: 1 }), '                auto-merged 3 · reverted 1');
});

test('the stats of a target show the auto-merge line', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runStats } = await import('../stats.mjs');
  const root = tempDir('factory-stats-automerge-');
  mkdirSync(join(root, 'targets'));
  writeFileSync(join(root, 'targets', 'demo.mjs'), `export default ${JSON.stringify({ ...cfg, baseBranch: 'main' })};\n`);
  const gh = {
    listAllPullRequests: async () => [pr(10, 'Fix undo', true), pr(11, 'Add redo', true), pr(20, 'Revert "Fix undo"', true)],
    listAllIssueComments: async () => [handed(10), handed(11)],
  };
  const lines = [];
  assert.equal(await runStats(['demo'], { factoryRoot: root, gh, log: (s) => lines.push(s) }), true);
  assert.match(stripVTControlCharacters(lines.join('\n')), /^ {16}auto-merged 2 · reverted 1$/m);
});

test('the stats of a target read pull requests once and comments once, whatever was merged or closed', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runStats } = await import('../stats.mjs');
  const root = tempDir('factory-stats-once-');
  mkdirSync(join(root, 'targets'));
  writeFileSync(join(root, 'targets', 'demo.mjs'), `export default ${JSON.stringify({ ...cfg, baseBranch: 'main' })};\n`);
  const at = '2026-11-10T10:00:00Z';
  const footer = '---\n🏭 Built by issue-to-pr-factory abc · gate confidence 85 · checks: x';
  const calls = [];
  const gh = {
    listAllPullRequests: async () => {
      calls.push('pulls');
      return [
        pr(10, 'Fix undo', true, { ref: 'factory/issue-1', state: 'closed', at, mergedAt: '2026-11-10T12:00:00Z', body: footer }),
        pr(11, 'Add redo', false, { ref: 'factory/issue-2', state: 'closed', at, mergedAt: null, body: '' }),
      ];
    },
    listAllIssueComments: async () => {
      calls.push('comments');
      return [{ ...handed(10), on: 10 }, { ...c(rework('please fix')), on: 1 }];
    },
  };
  const lines = [];
  assert.equal(await runStats(['demo'], { factoryRoot: root, gh, log: (s) => lines.push(s) }), true);
  assert.deepEqual(calls.sort(), ['comments', 'pulls']);
  const out = stripVTControlCharacters(lines.join('\n'));
  assert.match(out, /^ {16}auto-merged 1 · reverted 0$/m);
  assert.match(out, /^review {10}1\.0 reworks or stops per merged PR · median 2h to merge$/m);
  assert.match(out, /^ {7}80–89 {6}0 {9}1 {9}0$/m);
  assert.match(out, /^ {7}other {6}0 {9}0 {9}1$/m);
});

// Stats counts draft stops by their new wording as well as the old.
const list = '- existing test changed (M): test/readme.test.mjs';

test('a stop comment with the new draft wording counts as protected files (draft)', () => {
  const bodies = [
    stopped('implement', reasons.draft('https://github.com/x/y/pull/90', list), 'agent:needs-human', 'factory/issue-88'),
    stopped('review', reasons.reworkDraft(list), 'agent:needs-human'),
    stopped('merge', reasons.mergeDraft(list), 'agent:needs-human'),
  ];
  for (const body of bodies) {
    assert.doesNotMatch(body, /touches protected files/);
    assert.equal(stopLabel(body), 'protected files (draft)');
  }
});

describe('session usage', () => {
  const u = (turns, tokensIn, cachedIn, tokensOut, extra = {}) => ({ turns, durationMs: 1000, costUsd: 1, tokensIn, cachedIn, tokensOut, models: [], denials: 0, reason: 'completed', ...extra });
  const s = (issue, stage, usage, at = Date.parse('2026-11-10T10:00:00Z')) => ({ issue, stage, at, usage });

  test('count is exported from lib/usage.mjs', () => {
    assert.equal(count(180000), '180k');
    assert.equal(count(12_400_000), '12M');
  });

  test('groupAgentUse adds up sessions by stage, in the order the stages run', () => {
    const g = groupAgentUse([
      s(1, 'review', u(5, 1000, 900, 100)),
      s(1, 'implement', u(20, 10000, 9000, 2000)),
      s(2, 'implement', u(10, 5000, 5000, 1000)),
      s(2, 'gate', u(2, 500, 0, 50)),
      s(2, 'custom', u(1, 10, 0, 1)),
    ]);
    assert.deepEqual(g.stages.map(([name, x]) => [name, x.sessions, x.turns, x.tokensIn, x.cachedIn, x.tokensOut]), [
      ['gate', 1, 2, 500, 0, 50],
      ['implement', 2, 30, 15000, 14000, 3000],
      ['review', 1, 5, 1000, 900, 100],
      ['custom', 1, 1, 10, 0, 1],
    ]);
    assert.deepEqual([g.total.sessions, g.total.turns, g.total.tokensOut], [5, 38, 3151]);
  });

  test('groupAgentUse ranks the top 3 issues by cost', () => {
    const g = groupAgentUse([
      s(1, 'implement', u(1, 1, 0, 100, { costUsd: 1 })), s(1, 'review', u(1, 1, 0, 100, { costUsd: 1 })),
      s(2, 'implement', u(1, 1, 0, 10, { costUsd: 5 })),
      s(3, 'implement', u(1, 1, 0, 500, { costUsd: 0.5 })),
      s(4, 'implement', u(1, 1, 0, 10, { costUsd: 0.25 })),
      s(5, 'implement', u(1, 1, 0, 10, { costUsd: undefined })),
    ]);
    assert.deepEqual(g.top, [[2, 5], [1, 2], [3, 0.5]]);
  });

  test('groupAgentUse counts early stops by reason, unreadable sessions and refused tool calls', () => {
    const g = groupAgentUse([
      s(1, 'implement', u(1, 1, 0, 1, { reason: 'max_turns', denials: 2 })),
      s(1, 'review', u(1, 1, 0, 1, { reason: 'max_turns' })),
      s(2, 'implement', u(1, 1, 0, 1, { reason: 'prompt_too_long', denials: 3 })),
      s(2, 'review', u(1, 1, 0, 1, { reason: undefined })), // missing counts as completed
      s(3, 'implement', u(1, 1, 0, 1)),
      s(3, 'fix', null),
      s(3, 'fix', null),
    ]);
    assert.deepEqual(g.early, [['max_turns', 2], ['prompt_too_long', 1]]);
    assert.equal(g.unreadable, 2);
    assert.equal(g.denials, 5);
    assert.equal(g.stages.find(([name]) => name === 'fix')[1].sessions, 2);
  });

  test('groupAgentUse with since leaves out older sessions', () => {
    const g = groupAgentUse([
      s(1, 'implement', u(1, 1, 0, 1), Date.parse('2026-11-01T23:59:59Z')),
      s(2, 'implement', u(3, 1, 0, 1), Date.parse('2026-11-02T00:00:00Z')),
    ], '2026-11-02');
    assert.equal(g.total.sessions, 1);
    assert.equal(g.total.turns, 3);
    assert.equal(groupAgentUse([s(1, 'gate', u(1, 1, 0, 1), 0)], '2026-11-02').total.sessions, 0);
  });

  test('formatAgentUse prints the table and the summary lines', () => {
    const g = groupAgentUse([
      s(21, 'implement', u(200, 12_000_000, 11_280_000, 170_000, { reason: 'max_turns', denials: 4, costUsd: 6.1 })),
      s(12, 'review', u(41, 2_100_000, 2_037_000, 22_000, { denials: 1, costUsd: 3.1 })),
      s(12, 'gate', null),
    ]);
    assert.equal(formatAgentUse(g), [
      'agent use',
      '  stage       sessions   turns   tokens in (cached)      out   ≈ cost',
      '  gate               1       -                    -        -        -',
      '  implement          1     200            12M (94%)     170k    $6.10',
      '  review             1      41           2.1M (97%)      22k    $3.10',
      '  total              3     241            14M (94%)     192k    $9.20',
      '  most used: #21 ≈ $6.10 · #12 ≈ $3.10',
      '  stopped early: 1 max_turns · 1 unreadable (timed out or crashed)',
      '  tool calls refused: 5',
      '  (from session logs; ≈ cost is an estimate at API list price, not your bill)',
    ].join('\n'));
  });

  test('formatAgentUse says when there are no logs, or none since the date', () => {
    assert.equal(formatAgentUse(null), 'agent use       no session logs yet');
    assert.equal(formatAgentUse(groupAgentUse([])), 'agent use       no session logs yet');
    assert.equal(formatAgentUse(groupAgentUse([], '2026-11-02'), '2026-11-02'), 'agent use       no sessions since 2026-11-02');
    const quiet = formatAgentUse(groupAgentUse([s(1, 'gate', u(1, 10, 0, 5))]));
    assert.match(quiet, /\n {2}stopped early: none\n {2}tool calls refused: 0\n {2}\(from session logs; [^\n]+\)$/);
  });

  const result = (extra = {}) => JSON.stringify({ type: 'result', num_turns: 3, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 }, total_cost_usd: 0.25, permission_denials: [], terminal_reason: 'completed', ...extra });

  test('agentUseSection reads the log folders of a run', () => {
    const root = tempDir('stats-usage-');
    const logs = join(root, 'logs');
    mkdirSync(join(logs, 'issue-7'), { recursive: true });
    mkdirSync(join(logs, 'issue-8'), { recursive: true });
    mkdirSync(join(logs, 'not-an-issue'), { recursive: true });
    const at = Date.parse('2026-11-10T10:00:00Z');
    writeFileSync(join(logs, 'issue-7', `${at}-1-gate.json`), `${result()}\n--- stderr ---\nsome warning\n`);
    writeFileSync(join(logs, 'issue-7', `${at + 1}-2-implement.json`), result({ num_turns: 40, terminal_reason: 'max_turns', permission_denials: [{}, {}] }));
    writeFileSync(join(logs, 'issue-8', `${at}-1-implement.json`), '\n--- stderr ---\nkilled after 45 min\n'); // not JSON
    writeFileSync(join(logs, 'issue-8', 'notes.txt'), 'not a log');
    writeFileSync(join(logs, 'issue-8', 'checks-smoke.json'), result()); // not a session log name
    writeFileSync(join(logs, 'not-an-issue', `${at}-1-gate.json`), result());
    writeFileSync(join(logs, 'stray.json'), result());

    const sessions = readSessions(logs);
    assert.deepEqual(sessions.map((x) => [x.issue, x.stage, x.at, x.usage === null]).sort(), [
      [7, 'gate', at, false], [7, 'implement', at + 1, false], [8, 'implement', at, true],
    ].sort());

    const out = agentUseSection(logs);
    assert.match(out, /^agent use\n/);
    assert.match(out, /\n {2}\(from session logs; ≈ cost is an estimate at API list price, not your bill\)$/);
    assert.match(out, /\n {2}gate\s+1\s+3\s+1k \(90%\)\s+50\s+\$0\.25\n/);
    assert.match(out, /\n {2}implement\s+2\s+40\s/);
    assert.match(out, /\n {2}total\s+3\s+43\s/);
    assert.match(out, /most used: #7 ≈ \$0\.50\n/);
    assert.match(out, /stopped early: 1 max_turns · 1 unreadable \(timed out or crashed\)\n/);
    assert.match(out, /tool calls refused: 2\n/);

    assert.equal(agentUseSection(logs, '2026-12-01'), 'agent use       no sessions since 2026-12-01');
    assert.equal(agentUseSection(join(root, 'missing')), 'agent use       no session logs yet');
    assert.equal(readSessions(join(root, 'missing')), null);
  });

  test('a session log that cannot be read counts as an unreadable session, the others still count', () => {
    const logs = join(tempDir('stats-unreadable-'), 'logs');
    const at = Date.parse('2026-11-10T10:00:00Z');
    mkdirSync(join(logs, 'issue-7'), { recursive: true });
    writeFileSync(join(logs, 'issue-7', `${at}-1-gate.json`), result());
    mkdirSync(join(logs, 'issue-7', `${at + 1}-2-implement.json`)); // a folder: reading it fails
    assert.deepEqual(readSessions(logs).map((x) => [x.issue, x.stage, x.at, x.usage === null]).sort(), [
      [7, 'gate', at, false], [7, 'implement', at + 1, true],
    ].sort());
    const out = agentUseSection(logs);
    assert.match(out, /\n {2}total\s+2\s+3\s/);
    assert.match(out, /\n {2}stopped early: 1 unreadable \(timed out or crashed\)\n/);
  });

  test('formatAgentUse has no most used line when no session has a cost', () => {
    const g = groupAgentUse([s(1, 'gate', u(1, 10, 0, 5, { costUsd: undefined })), s(2, 'implement', null)]);
    assert.deepEqual(g.top, []);
    assert.equal(formatAgentUse(g), [
      'agent use',
      '  stage       sessions   turns   tokens in (cached)      out   ≈ cost',
      '  gate               1       1              10 (0%)        5        -',
      '  implement          1       -                    -        -        -',
      '  total              2       1              10 (0%)        5        -',
      '  stopped early: 1 unreadable (timed out or crashed)',
      '  tool calls refused: 0',
      '  (from session logs; ≈ cost is an estimate at API list price, not your bill)',
    ].join('\n'));
  });

  test('formatAgentUse shows no cached percentage without cachedIn or with no tokens in', () => {
    const g = groupAgentUse([s(1, 'gate', u(1, 0, 0, 5)), s(2, 'review', u(1, 2000, undefined, 5))]);
    const rows = formatAgentUse(g).split('\n').slice(2, 5);
    assert.deepEqual(rows, [
      '  gate               1       1                    0        5    $1.00',
      '  review             1       1                   2k        5    $1.00',
      '  total              2       2              2k (0%)       10    $2.00', // the gate's cachedIn 0 counts in the total
    ]);
  });
});

// npm run stats: how often the owner stepped in per merged pull request, and how long those waited to merge.
describe('review load', () => {
  const cfg = { repo: 'dennis-brutski/demo', owner: 'dennis-brutski' };
  const merged = (number, issue, at, mergedAt, extra = {}) => ({ number, ref: `factory/issue-${issue}`, repo: 'dennis-brutski/demo', at, mergedAt, author: 'dennis-brutski', ...extra });
  const on = (n, body, extra = {}) => ({ author: 'dennis-brutski', body, at: '2026-11-10T10:00:00Z', on: n, ...extra });
  const STOP = stopped('implement', 'The agent could not finish:\n\nNo.', 'agent:needs-human');
  const REWORK = '🏭 **Rework**\n\nRenamed a';
  const H = 3600000;

  test('countReviewLoad counts reworks and stops on each merged pull request and its issue', () => {
    const prs = [
      merged(10, 1, '2026-11-10T10:00:00Z', '2026-11-10T12:00:00Z'), // 2h
      merged(11, 2, '2026-11-10T10:00:00Z', '2026-11-11T10:00:00Z'), // 24h
      merged(12, 3, '2026-11-10T10:00:00Z', '2026-11-10T20:00:00Z'), // 10h
      merged(13, 4, '2026-11-10T10:00:00Z', '2026-11-10T11:00:00Z', { repo: 'mallory/demo' }), // a fork
      merged(14, 0, '2026-11-10T10:00:00Z', '2026-11-10T11:00:00Z', { ref: 'fix-typo' }), // not a factory branch
    ];
    const comments = [
      on(1, STOP, { at: '2026-10-01T10:00:00Z' }), // on the issue, before the pull request, and long before --since
      on(10, REWORK), on(10, STOP), // a rework that then stopped counts twice
      on(2, STOP, { author: 'mallory' }), // not the owner
      on(11, stopped('review', 'There are no new comments from you since the last push.', 'agent:needs-human')), // a park, not counted
      on(11, 'please rename it'), // the owner's own words
      on(12, REWORK),
      on(13, STOP), on(14, REWORK), on(4, STOP), // pull requests not counted
      on(99, STOP), // another issue
    ];
    assert.deepEqual(countReviewLoad(prs, comments, cfg), { merged: 3, steps: 4, medianMs: 10 * H });
  });

  test("countReviewLoad counts only the merged pull requests the factory's bot opened", () => {
    const prs = [merged(10, 1, '2026-11-10T10:00:00Z', '2026-11-10T12:00:00Z', { author: 'dennis-factory' }),
      merged(11, 2, '2026-11-10T10:00:00Z', '2026-11-11T10:00:00Z', { author: 'tim-factory' })];
    const bot = { ...cfg, bot: 'dennis-factory' };
    const comments = [on(10, REWORK, { author: 'dennis-factory' }), on(11, REWORK, { author: 'dennis-factory' })];
    assert.deepEqual(countReviewLoad(prs, comments, bot), { merged: 1, steps: 1, medianMs: 2 * H });
  });

  test('countReviewLoad with since counts pull requests opened from that day, with all their reworks and stops', () => {
    const prs = [
      merged(10, 1, '2026-11-01T23:59:59Z', '2026-11-02T10:00:00Z'),
      merged(11, 2, '2026-11-02T00:00:00Z', '2026-11-02T00:45:00Z'),
      merged(12, 3, '2026-11-02T00:00:00Z', '2026-11-02T01:15:00Z'),
    ];
    const comments = [on(1, STOP), on(2, STOP, { at: '2026-10-01T10:00:00Z' }), on(11, REWORK)];
    assert.deepEqual(countReviewLoad(prs, comments, cfg, '2026-11-02'), { merged: 2, steps: 2, medianMs: H });
  });

  test('countReviewLoad counts a stop once when two merged pull requests come from the same issue', () => {
    const prs = [
      merged(10, 1, '2026-11-10T10:00:00Z', '2026-11-10T12:00:00Z'),
      merged(11, 1, '2026-11-11T10:00:00Z', '2026-11-11T12:00:00Z'), // a second run after a revert
    ];
    assert.deepEqual(countReviewLoad(prs, [on(1, STOP)], cfg), { merged: 2, steps: 1, medianMs: 2 * H });
  });

  test('countReviewLoad with no merged pull requests counts nothing', () => {
    assert.deepEqual(countReviewLoad([], [on(1, STOP)], cfg), { merged: 0, steps: 0, medianMs: null });
  });

  test('formatReviewLoad shows the average and the median wait', () => {
    assert.equal(formatReviewLoad({ merged: 5, steps: 4, medianMs: 14.9 * H }), 'review          0.8 reworks or stops per merged PR · median 14h to merge');
    assert.equal(formatReviewLoad({ merged: 1, steps: 0, medianMs: 72 * H }), 'review          0.0 reworks or stops per merged PR · median 72h to merge');
  });

  test('formatReviewLoad shows whole minutes under an hour', () => {
    assert.equal(formatReviewLoad({ merged: 2, steps: 3, medianMs: 45.9 * 60000 }), 'review          1.5 reworks or stops per merged PR · median 45m to merge');
    assert.equal(formatReviewLoad({ merged: 2, steps: 3, medianMs: H }), 'review          1.5 reworks or stops per merged PR · median 1h to merge');
  });

  test('formatReviewLoad with no merged pull requests shows - , not NaN', () => {
    assert.equal(formatReviewLoad({ merged: 0, steps: 0, medianMs: null }), 'review          - reworks or stops per merged PR · median - to merge');
  });
});

// npm run stats: how well the gate confidence in a pull request's footer predicted how it went, and how often the gate stopped.
describe('gate calibration', () => {
  const cfg = { repo: 'dennis-brutski/demo', owner: 'dennis-brutski' };
  const pull = (number, issue, state, extra = {}) => ({ number, ref: `factory/issue-${issue}`, repo: 'dennis-brutski/demo',
    state: state === 'open' ? 'open' : 'closed', merged: state === 'merged', at: '2026-11-10T10:00:00Z', author: 'dennis-brutski', ...extra });
  const body = (number, confidence) => ({ number, body: `Closes #1\n\n---\n🏭 Built by issue-to-pr-factory abc · model opus · gate confidence ${confidence} · checks: x` });
  const on = (n, text, extra = {}) => ({ author: 'dennis-brutski', body: text, at: '2026-11-10T10:00:00Z', on: n, ...extra });
  const REWORK = '🏭 **Rework**\n\nRenamed a';
  const NOT_CLEAR = stopped('implement', reasons.notClear(40, 70, '- Which?'), 'agent:needs-human');
  const CONTRADICTS = stopped('implement', reasons.notClear(90, 70, '- Which?', '- A; not A'), 'agent:needs-human');
  const STOP = stopped('implement', 'The agent could not finish:\n\nNo.', 'agent:needs-human');
  const GATE_FAILED = stopped('implement', reasons.stepFailed('gate', 'the agent session failed'), 'agent:needs-human');
  const rows = (g) => Object.fromEntries(g.groups);

  test('countGate groups closed factory pull requests by the confidence in their footer', () => {
    const prs = [
      pull(10, 1, 'merged'), pull(11, 2, 'merged'), pull(12, 3, 'merged'), pull(13, 4, 'closed'),
      pull(14, 5, 'merged'), pull(15, 6, 'merged'), pull(16, 7, 'closed'),
      pull(17, 8, 'open'), // open: left out
      pull(18, 9, 'merged', { repo: 'mallory/demo' }), // a fork
      pull(19, 0, 'merged', { ref: 'fix-typo' }), // not a factory branch
    ];
    const bodies = [body(10, 75), body(11, 85), body(12, 89), body(13, 95), body(14, 100), body(15, 60), { number: 16, body: 'no footer' },
      body(17, 90), body(18, 90), body(19, 90)];
    const commentsOn = [
      on(12, REWORK), // on the pull request
      on(5, REWORK), // on the issue of #14
      on(2, STOP), on(11, 'please rename it'), // a stop and the owner's own words are not reworks
      on(10, REWORK, { author: 'mallory' }), // not the owner
    ];
    assert.deepEqual(rows(countGate(prs, bodies, commentsOn, [], cfg)), {
      '70–79': [1, 0, 0], '80–89': [1, 1, 0], '90+': [0, 1, 1], other: [1, 0, 1],
    });
  });

  test('countGate counts only the pull requests this factory\'s bot opened', () => {
    const prs = [pull(10, 1, 'merged', { author: 'dennis-factory' }), pull(11, 2, 'merged', { author: 'tim-factory' }), pull(12, 3, 'closed', { author: 'tim-factory' })];
    const g = countGate(prs, [body(10, 90), body(11, 90), body(12, 90)], [], [], { ...cfg, bot: 'dennis-factory' });
    assert.deepEqual(rows(g)['90+'], [1, 0, 0]);
  });

  test('countGate reads the confidence from the footer line, not from text above it', () => {
    const prs = [pull(10, 1, 'merged'), pull(11, 2, 'merged')];
    const bodies = [
      { number: 10, body: `The gate confidence 90 rule.\n\n${body(10, 75).body}` },
      { number: 11, body: 'Closes #2\n\nAt gate confidence 95 · it stops.' }, // no footer
    ];
    assert.deepEqual(rows(countGate(prs, bodies, [], [], cfg)), {
      '70–79': [1, 0, 0], '80–89': [0, 0, 0], '90+': [0, 0, 0], other: [1, 0, 0],
    });
  });

  test('countGate counts the owner\'s not clear enough stops, contradiction stops included, not failed gate sessions', () => {
    const comments = [on(1, NOT_CLEAR), on(2, CONTRADICTS), on(3, GATE_FAILED), on(4, STOP), on(5, NOT_CLEAR, { author: 'mallory' })];
    assert.equal(countGate([], [], [], comments, cfg).stops, 2);
  });

  test('countGate with since leaves out older pull requests and stops', () => {
    const prs = [pull(10, 1, 'merged', { at: '2026-11-01T23:59:59Z' }), pull(11, 2, 'merged', { at: '2026-11-02T00:00:00Z' })];
    const comments = [on(1, NOT_CLEAR, { at: '2026-11-01T23:59:59Z' }), on(2, NOT_CLEAR, { at: '2026-11-02T00:00:00Z' })];
    const g = countGate(prs, [body(10, 90), body(11, 90)], [], comments, cfg, '2026-11-02');
    assert.deepEqual(rows(g)['90+'], [1, 0, 0]);
    assert.equal(g.stops, 1);
  });

  test('formatGate prints every row, zeros included', () => {
    assert.equal(formatGate(countGate([], [], [], [], cfg)), [
      'gate',
      '  confidence  clean  reworked  unmerged',
      '       70–79      0         0         0',
      '       80–89      0         0         0',
      '         90+      0         0         0',
      '       other      0         0         0',
      '  not clear enough stops: 0',
      '  (clean: merged without rework · reworked: merged after rework · unmerged: closed unmerged)',
    ].join('\n'));
    assert.equal(formatGate({ groups: [['70–79', [1, 0, 0]], ['80–89', [2, 1, 0]], ['90+', [4, 0, 1]], ['other', [0, 0, 0]]], stops: 3 }), [
      'gate',
      '  confidence  clean  reworked  unmerged',
      '       70–79      1         0         0',
      '       80–89      2         1         0',
      '         90+      4         0         1',
      '       other      0         0         0',
      '  not clear enough stops: 3',
      '  (clean: merged without rework · reworked: merged after rework · unmerged: closed unmerged)',
    ].join('\n'));
  });
});

test('run as a script with --current, it reads the remote of the folder npm was called from (INIT_CWD)', () => {
  const folder = tempDir('factory-stats-init-cwd-');
  execFileSync('git', ['init', '-q', folder]);
  execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', 'https://github.com/me/not-a-target.git']);
  const script = fileURLToPath(new URL('../stats.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, '--current'], { encoding: 'utf8', cwd: dirname(script), env: { ...process.env, INIT_CWD: folder } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /this folder is not a target: https:\/\/github.com\/me\/not-a-target.git/);
});
