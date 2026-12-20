// What the factory reads back from an item's comments: one module answers every question about them.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { stopped, didNotStart, explore, rework, pullRequest, merged, NO_NEW_COMMENTS, autoMerged, autoMergeFailed, autoMergedOnPull, mergedByAutoMerge, reasons, usageLimitWait, ELSEWHERE, gateQuestions, checksFixed, ciFailed, approveSetup } from '../lib/comments.mjs';
import { thread, isFactory, isStop, isCountedStop, isPushed, isRework, isWriteup, stoppedStage, stopLabel, pullRequestOf, autoMergedPull, scoresOf, shaOf, isDraftStop, isBeforeSetupStop, blockersOf, filesOf, reasonOf } from '../lib/thread.mjs';
import { outcomeOf } from '../lib/history.mjs';
import { inbox } from '../lib/inbox.mjs';
import { config } from '../config.mjs';
import scorePad from './fixtures/web-app-target.mjs';
import { verifyBranch } from '../lib/verify.mjs';
import { list } from '../lib/text.mjs';
import { interpret } from '../lib/agent.mjs';
import { classify } from '../lib/eligibility.mjs';
import { fakeWorkspace, fakeView } from './fakes/workspace.mjs';
import { inRoot } from './fakes/root.mjs';

const OWNER = 'dennis-brutski', T = '2026-11-01T10:00:00Z', T2 = '2026-11-01T11:00:00Z';
const LABEL = 'agent:needs-human';
const c = (body, at = T2, author = OWNER) => ({ author, body, at });
const lastStop = (comments, owner) => thread(comments, owner).lastStop();
const lastPush = (comments, owner) => thread(comments, owner).lastPush();

test('every comment the factory writes is recognised as its own; others are not', () => {
  for (const body of [stopped('implement', 'x', LABEL), didNotStart('y', LABEL), explore('w', false, true), rework('s'), pullRequest('u'), merged])
    assert.ok(isFactory(body), body);
  assert.equal(isFactory('rename it'), false);
  assert.equal(isFactory('Factory stopped: do X'), false);
});

describe('whose comments', () => {
  const comments = [c('looks good', T), c(rework('s'), T2), c('mine too', T2, 'Dennis-Brutski'), c('hi', T2, 'mallory'), c(rework('t'), T2, 'mallory')];

  test('byOwner keeps the owner\'s comments in their order, the owner matching in any case', () => {
    assert.deepEqual(thread(comments, OWNER).byOwner.map((x) => x.body), ['looks good', rework('s'), 'mine too']);
  });

  test('factory keeps the owner\'s factory comments; own keeps the owner\'s own words', () => {
    assert.deepEqual(thread(comments, OWNER).factory.map((x) => x.body), [rework('s')]);
    assert.deepEqual(thread(comments, OWNER).own.map((x) => x.body), ['looks good', 'mine too']);
  });
});

test('what stopped() writes, lastStop() finds: the newest one since the push', () => {
  const comments = [
    c(stopped('implement', 'old reason', LABEL), '2026-11-01T09:30:00Z'),
    c(pullRequest('https://github.com/x/y/pull/50'), T),
    c(stopped('implement', 'RED', LABEL), T2),
    c(didNotStart('issue text was edited', LABEL), '2026-11-01T12:30:00Z'),
  ];
  assert.equal(lastStop(comments, OWNER), stopped('implement', 'RED', LABEL));
  assert.equal(lastStop([...comments, c(rework('s'), '2026-11-01T11:30:00Z')], OWNER), '');
  assert.equal(lastStop(comments.slice(0, 1), OWNER), stopped('implement', 'old reason', LABEL));
});

test('a "no new comments" stop is skipped', () => {
  const comments = [c(stopped('review', 'could not finish the rework', LABEL), '2026-11-01T10:30:00Z'), c(stopped('review', NO_NEW_COMMENTS, LABEL), T2)];
  assert.equal(lastStop([c(rework('s'), T), ...comments], OWNER), stopped('review', 'could not finish the rework', LABEL));
});

test('stop comments by others are ignored; the owner matches in any case', () => {
  assert.equal(lastStop([c(rework('s'), T), c(stopped('implement', 'RED', LABEL), T2, 'someone')], OWNER), '');
  assert.equal(lastStop([c(rework('s'), T), c(stopped('implement', 'RED', LABEL), T2, 'Dennis-Brutski')], OWNER), stopped('implement', 'RED', LABEL));
});

test('the last push is the newest factory comment by the owner that is not a stop', () => {
  assert.equal(lastPush([], OWNER), null);
  assert.equal(lastPush([c(pullRequest('u'), T), c(rework('s'), T2)], OWNER), T2);
  assert.equal(lastPush([c(rework('s'), T2), c(merged, T)], OWNER), T2);
  assert.equal(lastPush([c(merged, T), c(stopped('merge', 'RED', LABEL), T2), c(didNotStart('y', LABEL), T2)], OWNER), T);
  assert.equal(lastPush([c(merged, T), c('looks good', T2), c(rework('s'), T2, 'someone')], OWNER), T);
});

test('a usage-limit wait comment is neither a stop nor a push', () => {
  const wait = usageLimitWait(Date.parse(T2));
  assert.equal(isStop(wait), false);
  assert.equal(lastPush([c(merged, T), c(wait, T2)], OWNER), T);
  assert.equal(lastStop([c(stopped('implement', 'RED', LABEL), T), c(wait, T2)], OWNER), stopped('implement', 'RED', LABEL));
});

// ADR 0007: only the owner's own comments approve setup for a commit, never the factory's.
test('setup approvals are the full shas the owner names in their own comments', () => {
  const a = 'a'.repeat(40), b = '0123456789abcdef0123456789abcdef01234567';
  assert.deepEqual(thread([c(`approve protected setup ${a}`, T), c(`Read it, fine.\napprove protected setup ${b}\n`, T2, 'Dennis-Brutski')], OWNER).setupApprovals(), [a, b]);
});

test('setup approvals by others, in factory comments or without a full sha do not count', () => {
  const a = 'a'.repeat(40);
  assert.deepEqual(thread([
    c(`approve protected setup ${a}`, T, 'someone'),
    c(stopped('implement', `approve protected setup ${a}`, LABEL), T),
    c(`🏭 approve protected setup ${a}`, T),
    c(`approve protected setup ${a.slice(0, 7)}`, T),
    c(`approve protected setup ${a}0`, T),
    c(`please do not approve protected setup ${a}`, T),
  ], OWNER).setupApprovals(), []);
});

const URL = 'https://github.com/x/y/pull/50';

test('autoMergedPull reads the pull request number back, only from an Auto-merge comment', () => {
  assert.equal(autoMergedPull(autoMerged(URL, { reviewed: 'clean', lines: 3 })), 50);
  assert.equal(autoMergedPull(autoMergeFailed(URL, 'x')), null);
  assert.equal(autoMergedPull(`🏭 Pull request: ${URL}`), null);
  assert.equal(autoMergedPull(`please do 🏭 **Auto-merge**\n\n${URL}`), null);
});

// Stop reasons written in protected files keep their text there; these tests tie each one to its stats label.
describe('stop labels', () => {
  const cfg = { ...config, ...scorePad };
  // Every label a real text got in this block, so the last test can check each elsewhere reason was reached.
  const seen = new Set();
  const label = (reason, stage = 'implement') => {
    const got = stopLabel(stopped(stage, reason, 'agent:needs-human'));
    seen.add(got);
    return got;
  };
  const dir = inRoot('worktrees', 'issue-1');

  // lib/verify.mjs
  test('protected files before setup get their own label', async () => {
    const head = 'c'.repeat(40);
    const ws = fakeWorkspace({ headInfo: async () => ({ sha: head }), againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'package.json' }] }) });
    const { park } = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [] });
    assert.equal(label(park), 'protected files (before setup)');
    assert.ok(park.includes(`at ${head},`), park);
    assert.ok(park.includes(`\napprove protected setup ${head}\n`), park);
  });

  test('attribution lines get their own label', async () => {
    const ws = fakeWorkspace({ againstBase: async () => fakeView({ messages: async () => ['Fix undo\n\nCo-Authored-By: someone'] }) });
    const { park } = await verifyBranch(ws, cfg, dir);
    assert.equal(label(park), 'attribution lines');
  });

  test('a secret gets its own label', async () => {
    const diff = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n+' + 'sk-' + 'ant-' + 'x'.repeat(24);
    const ws = fakeWorkspace({ againstBase: async () => fakeView({ diff: async () => diff }) });
    const { park } = await verifyBranch(ws, cfg, dir);
    assert.equal(label(park), 'secret');
  });

  test('a binary file the secret check cannot read gets the secret label', async () => {
    const diff = 'diff --git a/bin.dat b/bin.dat\nnew file mode 100644\nBinary files /dev/null and b/bin.dat differ';
    const ws = fakeWorkspace({ againstBase: async () => fakeView({ diff: async () => diff }) });
    const { park } = await verifyBranch(ws, cfg, dir);
    assert.equal(label(park), 'secret');
  });

  test('CI workflow files are labelled workflow files', async () => {
    const ws = fakeWorkspace({ againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: '.github/workflows/ci.yml' }] }) });
    const { park } = await verifyBranch(ws, cfg, dir);
    assert.equal(label(park), 'workflow files');
  });

  test('dotfiles or editor folders at the repo root are labelled dotfiles', async () => {
    const ws = fakeWorkspace({ againstBase: async () => fakeView({ changes: async () => [{ status: 'A', path: '.bashrc' }] }) });
    const { park } = await verifyBranch(ws, cfg, dir);
    assert.ok(park.includes('adds dotfiles or editor folders'), park);
    assert.equal(label(park), 'dotfiles');
  });

  // lib/agent.mjs, as the stages wrap it: "The <step> step failed: <reason>"
  const session = (r, code = 0) => ({ code, timedOut: false, stderr: '', stdout: JSON.stringify({ type: 'result', session_id: 's1', ...r }) });
  const failed = (exec) => label(reasons.stepFailed('implement', interpret(exec, 45).reason));

  test('a timed-out session is labelled timed out', () => {
    assert.equal(failed({ code: null, timedOut: true, stderr: '', stdout: '' }), 'timed out / max turns / usage limit');
  });

  test('a session with no new step is labelled no new step, apart from a timed-out one', () => {
    const reason = interpret({ code: null, timedOut: false, idle: true, stderr: '', stdout: '' }, 120, { idleMin: 25, lastStep: '⚙ npm test' }).reason;
    assert.equal(label(reasons.stepFailed('implement', reason)), 'no new step');
  });

  test('a session that spent its budget is labelled budget cap', () => {
    assert.equal(failed(session({ is_error: true, terminal_reason: 'budget_exhausted', total_cost_usd: 2 })), 'budget cap');
  });

  test('a session stopped at max turns is labelled max turns', () => {
    assert.equal(failed(session({ is_error: true, terminal_reason: 'max_turns' })), 'timed out / max turns / usage limit');
  });

  test('a session that hit the usage limit is labelled usage limit', () => {
    assert.equal(failed(session({ is_error: true, result: "You've hit your usage limit" }, 1)), 'timed out / max turns / usage limit');
  });

  test('a session that failed for another reason is labelled agent session failed', () => {
    assert.equal(failed(session({ is_error: true, result: 'API error' }, 1)), 'agent session failed');
  });

  test('a session whose output is not JSON is labelled agent session failed', () => {
    assert.equal(failed({ code: 1, timedOut: false, stderr: 'boom', stdout: '' }), 'agent session failed');
  });

  test('a session without a status report is labelled no status report', () => {
    assert.equal(failed(session({ is_error: false, structured_output: null })), 'no status report');
  });

  // lib/eligibility.mjs, written by lib/loop.mjs as a did-not-start comment
  const T = '2026-11-01T10:00:00Z', LATER = '2026-11-01T11:00:00Z';
  const issue = (o) => ({
    number: 1, kind: 'issue', title: 't', body: 'b', author: 'mallory', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: config.owner, at: T }],
    comments: [], renames: [], headRef: null, headRepo: null, ...o,
  });
  const parked = (item) => {
    const c = classify(item, cfg);
    assert.equal(c.action, 'park');
    return c.reason;
  };

  test('an issue edited after approval is labelled edited after approval', () => {
    const reason = parked(issue({ bodyEditedAt: LATER }));
    assert.equal(stopLabel(didNotStart(reason, 'agent:needs-human')), 'edited after approval');
    assert.equal(label(reason), 'edited after approval');
  });

  test('an issue renamed after approval is labelled edited after approval', () => {
    const reason = parked(issue({ renames: [{ actor: 'mallory', at: LATER }] }));
    assert.equal(stopLabel(didNotStart(reason, 'agent:needs-human')), 'edited after approval');
    assert.equal(label(reason), 'edited after approval');
  });

  // Runs last: a matcher no real text above reaches would let its sentence be reworded unnoticed.
  test('every reason written elsewhere is matched by a real text above', () => {
    for (const { label: l } of ELSEWHERE) assert.ok(seen.has(l), `no real text gets the label ${l}`);
  });
});

// Sample arguments for every reason function. A new reason without a sample fails the first test.
const SAMPLES = {
  stepFailed: ['implement', 'something new went wrong'],
  stoppedByYou: ['implement'],
  readOnlyChanged: ['gate'],
  worktreeDirty: ['runs/demo/worktrees/issue-1'],
  conflictsWithBase: ['factory/issue-1', 'main', 'runs/demo/worktrees/issue-1'],
  setupFailed: ['npm ci', '<details>out</details>'],
  factoryError: ['gh api failed'],
  notOnBranch: ['factory/issue-1', null],
  uncommitted: [],
  heldOutFailed: ['node --test held/'],
  checkFailed: ['npm test', '<details>out</details>'],
  needsDecision: ['agent:explore', 'agent:implement'],
  notClear: [40, 70, '- Which?'],
  couldNotFinish: ['Missing a fixture.'],
  noChanges: [],
  couldNotFix: ['No.'],
  couldNotFixCheck: ['npm test', 'No.'],
  draft: ['https://github.com/x/y/pull/3', '- package.json'],
  couldNotRework: ['No.'],
  reworkDraft: ['- package.json'],
  mergeUnresolved: ['Gave up.'],
  mergeDraft: ['- package.json'],
};

const BLANK = { question: 'Should the limit count blank lines?', options: ['No, only code lines', 'Yes, every line'], recommended: 0 };
const NAME = { question: 'What is the flag called?', options: ['--max', '--limit', '--cap'], recommended: null };

test('lastNotClear finds the newest not-clear stop by the owner', () => {
  const lastNotClear = (comments, owner, before) => thread(comments, owner).lastNotClear(before);
  const older = stopped('implement', reasons.notClear(40, 70, gateQuestions([NAME]).text, '', '', null, true), LABEL);
  const newer = stopped('implement', reasons.notClear(40, 70, gateQuestions([BLANK]).text, '', '', null, true), LABEL);
  const other = stopped('implement', reasons.noChanges(), LABEL);
  assert.equal(lastNotClear([c(older, T), c(newer, T2), c(other, '2026-11-01T12:00:00Z')], OWNER), newer);
  assert.equal(lastNotClear([c(newer, T2, 'someone')], OWNER), '');
  assert.equal(lastNotClear([], OWNER), '');
  assert.equal(lastNotClear([c(older, T), c(newer, T2)], OWNER, T2), older, 'only stops older than the given time');
  assert.equal(lastNotClear([c(older, T), c(newer, T2)], OWNER, T), '');
});

test('every reason function has a label and a sample here', () => {
  assert.deepEqual(Object.keys(reasons).sort(), Object.keys(SAMPLES).sort());
  for (const [name, fn] of Object.entries(reasons)) assert.ok(fn.label && !fn.label.startsWith('other'), name);
});

test('stopLabel gives each reason function its own label, never other', () => {
  for (const [name, fn] of Object.entries(reasons)) {
    const body = stopped('implement', fn(...SAMPLES[name]), 'agent:needs-human', 'factory/issue-1');
    assert.equal(stopLabel(body), fn.label, name);
  }
});

// The reasons verify.mjs, agent.mjs and eligibility.mjs write are asserted in the `stop labels`
// block above, where they are produced the real way.
test('the four stages.mjs reasons stats used to show as other get labels of their own', () => {
  const label = (reason) => stopLabel(stopped('implement', reason, 'agent:needs-human', 'factory/issue-1'));
  assert.equal(label(reasons.readOnlyChanged('gate')), 'read-only step changed files');
  assert.equal(label(reasons.notOnBranch('factory/issue-1', null)), 'worktree not on its branch');
  assert.equal(label(reasons.notOnBranch('factory/issue-1', 'main')), 'worktree not on its branch');
  assert.equal(label(reasons.uncommitted()), 'agent left uncommitted changes');
  assert.equal(label(reasons.mergeUnresolved('Gave up.')), 'merge unresolved');
});

test('what rework() writes, isRework() recognises; other comments are not reworks', () => {
  assert.equal(isRework(rework('Renamed a')), true);
  for (const body of [stopped('review', 'x', LABEL), pullRequest('u'), 'Rework: please rename it', `say 🏭 **Rework**`]) assert.equal(isRework(body), false, body);
});

test('isStop: the stop and did-not-start comments, nothing else', () => {
  assert.equal(isStop(stopped('implement', 'Something broke.', 'agent:needs-human')), true);
  assert.equal(isStop(didNotStart('issue body changed', 'agent:needs-human')), true);
  assert.equal(isStop(merged), false);
  assert.equal(isStop('Factory stopped, I think'), false);
});

test('isCountedStop: a stop or did-not-start, but not a park for want of new comments', () => {
  assert.equal(isCountedStop(stopped('implement', 'RED', LABEL)), true);
  assert.equal(isCountedStop(didNotStart('issue body changed', LABEL)), true);
  assert.equal(isCountedStop(ciFailed(URL, null, LABEL, 'agent:review')), true);
  assert.equal(isCountedStop(stopped('review', NO_NEW_COMMENTS, LABEL)), false);
  assert.equal(isCountedStop(rework('s')), false);
});

describe('the merged comment on an auto-merged pull request', () => {
  const handOff = autoMergedOnPull({ reviewed: 'clean', lines: 3 });
  const at = new Date(2026, 10, 30, 22, 24).toISOString();
  const awaitsMergedComment = (comments, owner) => thread(comments, owner).awaitsMergedComment();

  test('is due once the owner handed the pull request over and no merged comment is there yet', () => {
    assert.equal(awaitsMergedComment([c(handOff)], OWNER), true);
    assert.equal(awaitsMergedComment([c(handOff), c(mergedByAutoMerge('abc1234', at))], OWNER), false);
  });
  test('is not due for a pull request merged by hand, or handed over by someone else', () => {
    assert.equal(awaitsMergedComment([], OWNER), false);
    assert.equal(awaitsMergedComment([c(pullRequest('https://github.com/a/b/pull/2'))], OWNER), false);
    assert.equal(awaitsMergedComment([c(handOff, T2, 'mallory')], OWNER), false);
    // The hand-off comment on the issue names the pull request by URL; it is not the one on the pull request.
    assert.equal(awaitsMergedComment([c(autoMerged('https://github.com/a/b/pull/2', { reviewed: 'clean', lines: 3 }))], OWNER), false);
  });
  test('a merged comment by someone else does not count', () => {
    assert.equal(awaitsMergedComment([c(handOff), c(mergedByAutoMerge('abc1234', at), T2, 'mallory')], OWNER), true);
  });
});

describe('what the history reads from a factory comment', () => {
  test('pullRequestOf reads the link of the pull request comment, and nothing else', () => {
    assert.equal(pullRequestOf(pullRequest('https://github.com/me/web/pull/12')), 'https://github.com/me/web/pull/12');
    assert.equal(pullRequestOf('Pull request: https://github.com/me/web/pull/12'), null); // not the factory's
    assert.equal(pullRequestOf(rework('Done.')), null);
  });

  test('isPushed is true for a rework, a check fix and a base merge, not for a stop or a pull request', () => {
    assert.equal(isPushed(rework('Done.')), true);
    assert.equal(isPushed(checksFixed('npm test', [])), true);
    assert.equal(isPushed(merged), true);
    assert.equal(isPushed(stopped('merge', 'It broke.', 'agent:needs-human')), false);
    assert.equal(isPushed(pullRequest('https://github.com/me/web/pull/12')), false);
  });

  test('stoppedStage reads the stage from the stop heading; null when it names none', () => {
    assert.equal(stoppedStage(stopped('review', 'It broke.', 'agent:needs-human')), 'review');
    assert.equal(stoppedStage(didNotStart('issue was edited after it was approved', 'agent:needs-human')), null);
    assert.equal(stoppedStage(rework('Done.')), null);
  });
});

test('isWriteup tells an explore write-up from other comments', () => {
  assert.equal(isWriteup(explore('Notes', true, true)), true);
  assert.equal(isWriteup(rework('Notes')), false);
  assert.equal(isWriteup('Factory explore write-up'), false);
});

test('lastWriteup is the owner\'s newest write-up without its heading; empty when there is none', () => {
  const lastWriteup = (comments) => thread(comments, OWNER).lastWriteup();
  assert.equal(lastWriteup([c(explore('Old', true, true), T), c(explore('New', false, true), T2), c(explore('Theirs', true, true), '2026-11-01T12:00:00Z', 'mallory')]),
    'New\n\nEasy to undo: no · Small reach: yes');
  assert.equal(lastWriteup([c(rework('s'), T)]), '');
});

test('pullRequest is the link the owner\'s newest pull request comment names; null when there is none', () => {
  const comments = [c(pullRequest('https://github.com/me/web/pull/9'), T2), c(pullRequest('https://github.com/me/web/pull/3'), T),
    c(pullRequest('https://github.com/me/web/pull/66'), '2026-11-01T12:00:00Z', 'mallory'), c('see https://github.com/me/web/pull/1', T2)];
  assert.equal(thread(comments, OWNER).pullRequest(), 'https://github.com/me/web/pull/9');
  assert.equal(thread([c(rework('s'))], OWNER).pullRequest(), null);
});

describe('the stage a stop heading names', () => {
  // The old readers disagreed here: lib/comments.mjs read only word characters, lib/inbox.mjs anything up to `)`.
  const stop = stopped('set-up', 'It broke.', LABEL);

  test('every stage stopped() can write is read back, the CI stop too', () => {
    for (const stage of ['implement', 'explore', 'review', 'merge', 'set-up', 'fix up', 'a (b)']) assert.equal(stoppedStage(stopped(stage, 'x', LABEL)), stage, stage);
    assert.equal(stoppedStage(ciFailed(URL, null, LABEL, 'agent:review')), 'CI');
    assert.equal(stoppedStage(`say ${stopped('review', 'x', LABEL)}`), null);
  });

  test('history and the inbox give the same stage for one stop', () => {
    const comments = [c(stop, T)];
    const outcome = outcomeOf({ startedAt: Date.parse(T) - 1, nextAt: null }, comments, OWNER);
    const item = { number: 7, kind: 'issue', title: 'T', body: 'B', labels: [LABEL], comments, headRef: null, assignees: [OWNER] };
    const entry = inbox({ candidates: [item], openIssues: [], cfg: { ...config, repo: 'me/web', owner: OWNER, runDir: inRoot('runs', 'web') } }).stopped[0];
    assert.equal(outcome.kind === 'stopped' && outcome.stage, 'set-up');
    assert.equal(entry.stage, 'set-up');
  });
});

describe('what a stop names for the owner to answer', () => {
  const SHA = '0123456789abcdef0123456789abcdef01234567';

  test('scoresOf reads the confidence and what it needs from a not-clear stop', () => {
    assert.deepEqual(scoresOf(stopped('gate', reasons.notClear(55, 70, gateQuestions(['Which page?']).text), LABEL)), { confidence: 55, needs: 70 });
  });

  test('scoresOf gives no scores for another stop, even when its output quotes them, or for none', () => {
    const stop = stopped('implement', reasons.checkFailed('npm test', 'expected "(confidence 55 of 100, needs 70)"'), LABEL);
    assert.deepEqual(scoresOf(stop), { confidence: null, needs: null });
    assert.deepEqual(scoresOf(''), { confidence: null, needs: null });
  });

  test('shaOf reads the full sha of the approval line a stop quotes, with Windows line ends too', () => {
    const stop = stopped('implement', `Approve with:\n\n\`\`\`\n${approveSetup(SHA)}\n\`\`\``, LABEL);
    assert.equal(shaOf(stop), SHA);
    assert.equal(shaOf(stop.replace(/\n/g, '\r\n')), SHA);
  });

  test('shaOf is null when no line is a whole approval with a full sha', () => {
    assert.equal(shaOf(stopped('implement', 'approve it', LABEL)), null);
    assert.equal(shaOf(`please ${approveSetup(SHA)}`), null);
    assert.equal(shaOf(approveSetup(SHA.slice(0, 7))), null);
  });
});

describe('what kind of stop it is, written by lib/comments.mjs and read back here', () => {
  const URL = 'https://github.com/me/web/pull/12';
  const beforeSetup = async (files) => {
    const ws = fakeWorkspace({ headInfo: async () => ({ sha: 'c'.repeat(40) }),
      againstBase: async () => fakeView({ changes: async () => files.map((path) => ({ status: 'M', path })) }) });
    const { park } = await verifyBranch(ws, { ...config, ...scorePad }, inRoot('worktrees', 'issue-1'), { before: 'setup', approvals: [] });
    return stopped('implement', park, LABEL);
  };

  test('every draft stop is a draft, whichever stage pushed it', () => {
    for (const stop of [stopped('implement', reasons.draft(URL, list(['package.json'])), LABEL),
      stopped('review', reasons.reworkDraft(list(['package.json'])), LABEL),
      stopped('merge', reasons.mergeDraft(list(['package.json'])), LABEL)]) {
      assert.equal(isDraftStop(stop), true, stop);
      assert.equal(isBeforeSetupStop(stop), false, stop);
    }
  });

  test('a stop before setup is before setup, not a draft', async () => {
    const stop = await beforeSetup(['package.json']);
    assert.equal(isBeforeSetupStop(stop), true);
    assert.equal(isDraftStop(stop), false);
  });

  test('another stop is neither, even when its output quotes their words', () => {
    const stop = stopped('implement', reasons.checkFailed('npm test', 'changes files you should check; did not run setup with network'), LABEL);
    assert.equal(isDraftStop(stop), false);
    assert.equal(isBeforeSetupStop(stop), false);
    assert.equal(isDraftStop(''), false);
  });

  test('filesOf lists the files a stop before setup names', async () => {
    assert.deepEqual(filesOf(await beforeSetup(['package.json', 'src/app.js'])), ['protected file changed: package.json']);
  });

  test('filesOf lists the files a draft stop names', () => {
    assert.deepEqual(filesOf(stopped('implement', reasons.draft(URL, list(['package.json', 'biome.json'])), LABEL)), ['package.json', 'biome.json']);
  });

  test('blockersOf reads what blocked a not-clear stop besides its confidence', () => {
    const { text, coded } = gateQuestions([{ question: 'Which page?', options: ['home', 'about'], recommended: 0 }, 'Why?']);
    const stop = stopped('gate', reasons.notClear(85, 70, text, list(['A\n  more', 'B']), list(['M']),
      { clarity: 1, size: 3, checkable: 1 }, coded, list(['C: d'])), LABEL);
    assert.deepEqual(blockersOf(stop), { contradictions: ['A', 'B'], wrongClaims: ['C: d'], low: ['clarity', 'checkable'], questions: ['Which page?', 'Why?'] });
  });

  test('blockersOf gives the texts of plain questions', () => {
    const stop = stopped('gate', reasons.notClear(55, 70, gateQuestions(['Which page?', 'Which width?']).text), LABEL);
    assert.deepEqual(blockersOf(stop)?.questions, ['Which page?', 'Which width?']);
  });

  test('blockersOf: an older not-clear stop without scores or lists has empty blockers', () => {
    const stop = stopped('gate', reasons.notClear(55, 70, gateQuestions([]).text), LABEL);
    assert.deepEqual(blockersOf(stop), { contradictions: [], wrongClaims: [], low: [], questions: [] });
  });

  test('blockersOf is null for another stop, even when its output quotes the sections', () => {
    const stop = stopped('implement', reasons.checkFailed('npm test', 'Contradictions:\n\n- A\n\nQuestions:\n\n- q'), LABEL);
    assert.equal(blockersOf(stop), null);
    assert.equal(blockersOf(''), null);
  });

  test('scoresOf reads a not-clear stop with its three scores too', () => {
    const stop = stopped('gate', reasons.notClear(85, 70, '- q', '', '', { clarity: 2, size: 3, checkable: 1 }), LABEL);
    assert.deepEqual(scoresOf(stop), { confidence: 85, needs: 70 });
  });
});

test("a stop's reason: its first paragraph after the heading as the detail, the rest of it as more", () => {
  const stop = '🏭 **Factory stopped (implement).**\n\n`npm test` failed when the factory ran the checks:\n\nexpected 1, got 2\n\nRemove the `agent:needs-human` label to try again.';
  assert.deepEqual(reasonOf(stop), {
    detail: '`npm test` failed when the factory ran the checks:',
    more: '`npm test` failed when the factory ran the checks:\n\nexpected 1, got 2\n\nRemove the `agent:needs-human` label to try again.',
  });
});

test('a one-paragraph reason has no more, a stop without a reason is its whole text, and a hand-set label says so', () => {
  assert.deepEqual(reasonOf('🏭 **Factory stopped (merge).**\n\nThe merge is still unresolved.'), { detail: 'The merge is still unresolved.', more: null });
  assert.deepEqual(reasonOf('🏭 **Factory stopped (merge).**\n'), { detail: '🏭 **Factory stopped (merge).**', more: null });
  assert.deepEqual(reasonOf(null), { detail: 'The label was set by hand.', more: null });
});

describe('bot and owner as different logins', () => {
  const who = { owner: OWNER, bot: 'dennis-factory', approvers: [OWNER, 'tim'] };
  const comments = [
    c(stopped('implement', 'RED', LABEL), T, 'dennis-factory'), c('1a', T2), c('also this', T2, 'tim'), c('do it all', T2, 'sam'),
    c(rework('fake'), T2), c(approveSetup('a'.repeat(40)), T2, 'tim'), c(approveSetup('b'.repeat(40)), T2, 'sam'),
  ];

  test("the factory's comments are the bot's 🏭 comments, not the owner's", () =>
    assert.deepEqual(thread(comments, who).factory.map((x) => x.author), ['dennis-factory']));
  test("own words are the approvers' comments that are not the factory's", () =>
    assert.deepEqual(thread(comments, who).own.map((x) => x.body), ['1a', 'also this', approveSetup('a'.repeat(40))]));
  test("the last stop is the bot's", () =>
    assert.equal(thread(comments, who).lastStop(), stopped('implement', 'RED', LABEL)));
  test("only approvers approve setup", () =>
    assert.deepEqual(thread(comments, who).setupApprovals(), ['a'.repeat(40)]));
  test('without bot and approvers the owner is both', () =>
    assert.deepEqual(thread([c(rework('s'), T), c('ok', T2)], { owner: OWNER }).factory.map((x) => x.body), [rework('s')]));
});
