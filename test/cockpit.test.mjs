import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cockpit } from '../lib/cockpit.mjs';
import { targetHalted, targetLeftOut } from '../lib/log-lines.mjs';

const repo = 'o/r';
const fresh = (lines = []) => {
  const c = cockpit({ repo });
  for (const [msg, at = 0] of lines) c.feed(msg, at);
  return c;
};
const run = (c, issue = 12) => c.state().runs.find((r) => r.issue === issue);

describe('phase and warnings', () => {
  test('a fresh state is starting with nothing in it', () => {
    assert.deepEqual(fresh().state(), { repo, phase: 'starting', warnings: [], poll: null, nextCheckAt: null, runs: [] });
  });

  test('the factory started line sets the phase to running', () => {
    const c = fresh();
    assert.equal(c.feed('factory started for o/r (main) at abc — polling every 2 min, up to 2 at a time', 1), true);
    assert.equal(c.state().phase, 'running');
  });

  test('stopping and stopped set the phase', () => {
    const c = fresh();
    assert.equal(c.feed('stopping', 1), true);
    assert.equal(c.state().phase, 'stopping');
    assert.equal(c.feed('stopped', 2), true);
    assert.equal(c.state().phase, 'stopped');
  });

  test('the same phase again changes nothing', () => {
    const c = fresh([['stopping']]);
    assert.equal(c.feed('stopping', 1), false);
  });

  test('a warning line adds its text to the warnings', () => {
    const c = fresh();
    assert.equal(c.feed('warning: base branch lacks x', 1), true);
    assert.deepEqual(c.state().warnings, ['base branch lacks x']);
  });

  test('the poll line is kept as it is', () => {
    const c = fresh();
    assert.equal(c.feed('2 running · plan 5h 54% · week 92%', 1), true);
    assert.equal(c.state().poll, '2 running · plan 5h 54% · week 92%');
    assert.equal(c.feed('0 eligible', 2), true);
    assert.equal(c.state().poll, '0 eligible');
    assert.equal(c.feed('0 eligible', 3), false);
  });

  test('the usage-limit wait line puts the wait into the poll line at once', () => {
    const at = new Date(2026, 11, 5, 2, 53).getTime();
    const c = fresh([['2 running · plan 5h 100% (resets 06:30) · week 75%', at]]);
    assert.equal(c.feed('usage limit reached; waiting until 2026-12-05 06:30', at), true);
    assert.equal(c.state().poll, '2 running · usage limit until 06:30 · plan 5h 100% (resets 06:30) · week 75%');
  });

  test('a usage-limit wait line before any poll line counts as 0 eligible', () => {
    const at = new Date(2026, 11, 5, 2, 53).getTime();
    const c = fresh();
    assert.equal(c.feed('usage limit reached; waiting until 2026-12-05 06:30', at), true);
    assert.equal(c.state().poll, '0 eligible · usage limit until 06:30');
  });

  test('a usage-limit wait that ends on another day keeps its date', () => {
    const at = new Date(2026, 11, 5, 2, 53).getTime();
    const c = fresh([['0 eligible · plan week 100%', at]]);
    c.feed('usage limit reached; waiting until 2026-12-08 09:00', at);
    assert.equal(c.state().poll, '0 eligible · usage limit until 2026-12-08 09:00 · plan week 100%');
  });

  test('the same usage-limit wait line again changes nothing', () => {
    const at = new Date(2026, 11, 5, 2, 53).getTime();
    const c = fresh([['2 running · plan 5h 100%', at], ['usage limit reached; waiting until 2026-12-05 06:30', at]]);
    assert.equal(c.feed('usage limit reached; waiting until 2026-12-05 06:30', at + 1), false);
    assert.equal(c.state().poll, '2 running · usage limit until 06:30 · plan 5h 100%');
  });

  test('a later usage-limit wait line replaces the earlier wait', () => {
    const at = new Date(2026, 11, 5, 2, 53).getTime();
    const c = fresh([['1 running · usage limit until 06:30 · plan 5h 100%', at]]);
    c.feed('usage limit reached; waiting until 2026-12-05 07:00', at);
    assert.equal(c.state().poll, '1 running · usage limit until 07:00 · plan 5h 100%');
  });

  test('a poll line without a wait replaces the wait', () => {
    const at = new Date(2026, 11, 5, 2, 53).getTime();
    const c = fresh([['2 running · plan 5h 100%', at], ['usage limit reached; waiting until 2026-12-05 06:30', at]]);
    assert.equal(c.state().poll, '2 running · usage limit until 06:30 · plan 5h 100%');
    assert.equal(c.feed('0 eligible · plan 5h 3%', at + 1), true);
    assert.equal(c.state().poll, '0 eligible · plan 5h 3%');
  });

  test('a line that matches nothing changes nothing', () => {
    const c = fresh();
    assert.equal(c.feed('something else entirely', 1), false);
    assert.deepEqual(c.state(), fresh().state());
  });

  test('a multi-line message is read by its first line only', () => {
    const c = fresh();
    assert.equal(c.feed('something else\nwarning: hidden', 1), false);
    assert.equal(c.feed('warning: shown\nstopped', 1), true);
    assert.deepEqual(c.state().warnings, ['shown']);
    assert.equal(c.state().phase, 'starting');
  });

  test('the state is a fresh object each time', () => {
    const c = fresh([['#12 implement started', 1]]);
    const s = c.state();
    s.runs[0].step = 'changed';
    s.warnings.push('x');
    assert.equal(run(c).step, null);
    assert.deepEqual(c.state().warnings, []);
  });
});

describe('runs', () => {
  test('a started line with a title opens a running run at all zeros', () => {
    const c = fresh();
    assert.equal(c.feed('#12 implement started (Fix the thing)', 1000), true);
    assert.deepEqual(c.state().runs, [{
      issue: 12, stage: 'implement', title: 'Fix the thing', status: 'running', startedAt: 1000,
      session: null, step: null, lastStepAt: null, endedAt: null, end: null,
      costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, denials: 0, sessions: 0,
      steps: [], activity: [],
    }]);
  });

  test('a started line on a pull request has no title', () => {
    const c = fresh([['#13 review started on PR #40', 5]]);
    assert.equal(run(c, 13).stage, 'review');
    assert.equal(run(c, 13).title, null);
  });

  test('a session started line sets the session', () => {
    const c = fresh([['#12 implement started', 1]]);
    assert.equal(c.feed('#12 implement session started', 2), true);
    assert.equal(run(c).session, 'implement');
  });

  test('an agent step sets the step, its time and the session', () => {
    const c = fresh([['#12 implement started', 1], ['#12 implement session started', 2]]);
    assert.equal(c.feed('#12 gate step: Read lib/a.mjs', 2000), true);
    assert.equal(run(c).step, 'Read lib/a.mjs');
    assert.equal(run(c).lastStepAt, 2000);
    assert.equal(run(c).session, 'gate');
  });

  test('a factory step sets the step and leaves the session', () => {
    const c = fresh([['#12 implement started', 1], ['#12 implement session started', 2]]);
    assert.equal(c.feed('#12 factory step: running checks', 3000), true);
    assert.equal(run(c).step, 'running checks');
    assert.equal(run(c).lastStepAt, 3000);
    assert.equal(run(c).session, 'implement');
  });

  test('a done line with a link ends the run as done', () => {
    const c = fresh([['#12 implement started', 1]]);
    assert.equal(c.feed('#12 implement done: https://github.com/o/r/pull/41', 5000), true);
    const r = run(c);
    assert.deepEqual([r.status, r.endedAt, r.end], ['done', 5000, 'https://github.com/o/r/pull/41']);
  });

  test('a bare done line ends the run with no end text', () => {
    const c = fresh([['#12 rework started', 1]]);
    assert.equal(c.feed('#12 rework done', 5000), true);
    assert.deepEqual([run(c).status, run(c).end], ['done', null]);
  });

  test('a parked line with or without a stage parks the run', () => {
    for (const line of ['#12 parked: tests fail', '#12 implement parked: tests fail']) {
      const c = fresh([['#12 implement started', 1]]);
      assert.equal(c.feed(line, 7), true);
      assert.deepEqual([run(c).status, run(c).end, run(c).endedAt], ['parked', 'tests fail', 7]);
    }
  });

  test('a failed or crashed line fails the run', () => {
    for (const line of ['#12 implement failed: boom', '#12 implement crashed: boom']) {
      const c = fresh([['#12 implement started', 1]]);
      assert.equal(c.feed(line, 7), true);
      assert.deepEqual([run(c).status, run(c).end], ['failed', 'boom']);
    }
  });

  test('a promoted line ends the run as done, and the next stage starts', () => {
    const c = fresh([['#12 explore started (T)', 1]]);
    assert.equal(c.feed('#12 explore promoted: explore found it safe; queued for implement', 5), true);
    assert.deepEqual([run(c).status, run(c).end, run(c).endedAt], ['done', 'explore found it safe; queued for implement', 5]);
    assert.equal(c.feed('#12 implement started (T)', 6), true);
    assert.deepEqual([run(c).stage, run(c).status, run(c).startedAt], ['implement', 'running', 6]);
  });

  test('a bare promoted line ends the run as done with no end text', () => {
    const c = fresh([['#12 explore started', 1]]);
    assert.equal(c.feed('#12 explore promoted', 5), true);
    assert.deepEqual([run(c).status, run(c).end], ['done', null]);
  });

  test('a run stopped at the usage limit is parked, and a later start is taken', () => {
    const c = fresh([['#12 implement started', 1]]);
    assert.equal(c.feed('#12 implement stopped at the usage limit', 5), true);
    assert.deepEqual([run(c).status, run(c).end, run(c).endedAt], ['parked', 'stopped at the usage limit', 5]);
    assert.equal(c.feed('#12 implement started', 9), true);
    assert.deepEqual([run(c).status, run(c).startedAt], ['running', 9]);
  });

  test('an ended run takes no more lines', () => {
    const c = fresh([['#12 implement started', 1], ['#12 implement done', 2]]);
    assert.equal(c.feed('#12 gate step: x', 3), false);
    assert.equal(c.feed('#12 implement parked: late', 3), false);
    assert.equal(run(c).status, 'done');
  });

  test('a new start for an ended run replaces it', () => {
    const c = fresh([['#12 implement started (Old)', 1], ['#12 implement session ended · 1 turn · 1s · 1k in · 1k out · ≈ $1.00', 2], ['#12 implement parked: no', 3]]);
    assert.equal(c.feed('#12 rework started on PR #40', 10), true);
    assert.equal(c.state().runs.length, 1);
    const r = run(c);
    assert.deepEqual([r.stage, r.title, r.status, r.startedAt, r.end, r.sessions, r.costUsd], ['rework', null, 'running', 10, null, 0, 0]);
  });

  test('a second start for a running run is ignored', () => {
    const c = fresh([['#12 implement started', 1]]);
    assert.equal(c.feed('#12 review started', 2), false);
    assert.equal(run(c).stage, 'implement');
  });

  test('lines for an issue with no run are ignored', () => {
    const c = fresh();
    for (const line of ['#99 gate step: x', '#99 factory step: x', '#99 implement session started', '#99 implement session ended', '#99 implement done', '#99 parked: x', '#99 implement failed: x']) {
      assert.equal(c.feed(line, 1), false, line);
    }
    assert.deepEqual(c.state().runs, []);
  });

  test('running runs come first, then ended runs newest first', () => {
    const c = fresh([
      ['#1 implement started', 1], ['#2 implement started', 2], ['#3 implement started', 3],
      ['#1 implement done', 10], ['#3 implement done', 20],
    ]);
    assert.deepEqual(c.state().runs.map((r) => r.issue), [2, 3, 1]);
  });

  test('at most 20 ended runs are kept, the oldest dropped first, running runs never', () => {
    const c = fresh([['#100 implement started', 0], ['#101 implement started', 0]]);
    for (let i = 1; i <= 22; i++) {
      c.feed(`#${i} implement started`, i);
      c.feed(`#${i} implement done`, 100 + i);
    }
    const issues = c.state().runs.map((r) => r.issue);
    assert.equal(issues.length, 22);
    assert.deepEqual(issues.slice(0, 2).sort(), [100, 101]);
    assert.deepEqual(issues.slice(2), Array.from({ length: 20 }, (_, k) => 22 - k));
  });
});

describe('usage', () => {
  const started = () => fresh([['#12 implement started', 1]]);
  const usage = (r) => ({ sessions: r.sessions, tokensIn: r.tokensIn, cachedIn: r.cachedIn, tokensOut: r.tokensOut, costUsd: r.costUsd, denials: r.denials });

  test('a session ended line adds its usage to the run', () => {
    const c = started();
    assert.equal(c.feed('#12 gate session ended · 3 turns · 41s · 12k in (80% cached) · 3.4k out · ≈ $0.42', 2), true);
    assert.deepEqual(usage(run(c)), { sessions: 1, tokensIn: 12000, cachedIn: 9600, tokensOut: 3400, costUsd: 0.42, denials: 0 });
  });

  test('a second session ended line adds up, M counting a million', () => {
    const c = started();
    c.feed('#12 gate session ended · 3 turns · 41s · 12k in (80% cached) · 3.4k out · ≈ $0.42', 2);
    c.feed('#12 implement session ended · 20 turns · 9m12s · 1.3M in (95% cached) · 18k out · ≈ $3.10 · 2 denied', 3);
    assert.deepEqual(usage(run(c)), { sessions: 2, tokensIn: 1312000, cachedIn: 1244600, tokensOut: 21400, costUsd: 3.52, denials: 2 });
  });

  test('plain counts and a count with no cached share are read', () => {
    const c = started();
    c.feed('#12 implement session ended · 1 turn · 5s · 812 in · 40 out', 2);
    assert.deepEqual(usage(run(c)), { sessions: 1, tokensIn: 812, cachedIn: 0, tokensOut: 40, costUsd: 0, denials: 0 });
  });

  test('a bare session ended line only counts the session', () => {
    const c = started();
    assert.equal(c.feed('#12 implement session ended', 2), true);
    assert.deepEqual(usage(run(c)), { sessions: 1, tokensIn: 0, cachedIn: 0, tokensOut: 0, costUsd: 0, denials: 0 });
  });

  test('a local run with no token counts only counts the session', () => {
    const c = started();
    c.feed('#12 implement session ended · 3 turns · 41s · local, no token counts', 2);
    assert.deepEqual(usage(run(c)), { sessions: 1, tokensIn: 0, cachedIn: 0, tokensOut: 0, costUsd: 0, denials: 0 });
  });

  test('a local run with token counts only counts the session', () => {
    const c = started();
    c.feed('#12 implement session ended · 3 turns · 41s · 12k in · 3.4k out · local', 2);
    assert.deepEqual(usage(run(c)), { sessions: 1, tokensIn: 0, cachedIn: 0, tokensOut: 0, costUsd: 0, denials: 0 });
  });

  test('a local run counts its denied calls, from a session that ended and from a killed one', () => {
    const c = started();
    c.feed('#12 gate session ended · 3 turns · 41s · 12k in · 3.4k out · local · 1 denied', 2);
    c.feed('#12 implement session ended · 2 denied', 3);
    assert.deepEqual(usage(run(c)), { sessions: 2, tokensIn: 0, cachedIn: 0, tokensOut: 0, costUsd: 0, denials: 3 });
  });

  test('a session ended line ends the session', () => {
    const c = fresh([['#12 implement started', 1], ['#12 implement session started', 2]]);
    c.feed('#12 implement session ended', 3);
    assert.equal(run(c).session, null);
  });
});

describe('steps and activity', () => {
  const started = () => fresh([['#12 implement started', 1]]);

  test('session starts and factory steps are kept as steps in order', () => {
    const c = started();
    c.feed('#12 gate session started', 10);
    c.feed('#12 factory step: setup', 20);
    c.feed('#12 implement session started', 30);
    c.feed('#12 factory step: brakes', 40);
    assert.deepEqual(run(c).steps, [
      { name: 'gate', kind: 'agent', at: 10, failed: false },
      { name: 'setup', kind: 'factory', at: 20, failed: false },
      { name: 'implement', kind: 'agent', at: 30, failed: false },
      { name: 'brakes', kind: 'factory', at: 40, failed: false },
    ]);
  });

  test('a checks failed line marks the last step failed', () => {
    const c = fresh([['#12 implement started', 1], ['#12 factory step: checks', 2]]);
    assert.equal(c.feed('#12 checks failed, starting a fix session', 3), true);
    assert.deepEqual(run(c).steps, [{ name: 'checks', kind: 'factory', at: 2, failed: true }]);
  });

  test('a checks failed line with no step changes nothing', () => {
    const c = started();
    assert.equal(c.feed('#12 checks failed, starting a fix session', 3), false);
    assert.deepEqual(run(c).steps, []);
  });

  test('a checks failed line for an issue with no run changes nothing', () => {
    const c = fresh();
    assert.equal(c.feed('#12 checks failed, starting a fix session', 3), false);
  });

  test('the activity keeps the newest 50 step lines, the factory\'s too', () => {
    const c = started();
    for (let i = 1; i <= 52; i++) c.feed(`#12 implement step: line ${i}`, 100 + i);
    c.feed('#12 factory step: brakes', 999);
    const a = run(c).activity;
    assert.equal(a.length, 50);
    assert.deepEqual(a[0], { session: 'implement', text: 'line 4', at: 104 });
    assert.deepEqual(a[49], { session: 'factory', text: 'brakes', at: 999 });
  });

  test('changing the returned steps or activity leaves the state unchanged', () => {
    const c = fresh([['#12 implement started', 1], ['#12 gate session started', 2], ['#12 gate step: x', 3]]);
    const s = c.state();
    s.runs[0].steps[0].name = 'changed';
    s.runs[0].activity.push({ session: 'y', text: 'y', at: 4 });
    s.runs[0].activity[0].text = 'changed';
    assert.deepEqual(run(c).steps, [{ name: 'gate', kind: 'agent', at: 2, failed: false }]);
    assert.deepEqual(run(c).activity, [{ session: 'gate', text: 'x', at: 3 }]);
  });
});

describe('next check', () => {
  const T = new Date(2026, 11, 5, 2, 53).getTime();

  test('a check line sets the next check to its time plus pollSec', () => {
    const c = cockpit({ repo, pollSec: () => 60 });
    c.feed('0 eligible', T);
    assert.equal(c.state().nextCheckAt, T + 60000);
  });

  test('the same check line again moves the next check on and changes the state', () => {
    const c = cockpit({ repo, pollSec: () => 60 });
    c.feed('2 running · plan 5h 54%', T);
    assert.equal(c.feed('2 running · plan 5h 54%', T + 90000), true);
    assert.equal(c.state().nextCheckAt, T + 90000 + 60000);
  });

  test('there is no next check before any check line', () => {
    assert.equal(cockpit({ repo, pollSec: () => 60 }).state().nextCheckAt, null);
  });

  test('there is no next check once the factory is stopping or stopped', () => {
    const c = cockpit({ repo, pollSec: () => 60 });
    c.feed('0 eligible', T);
    c.feed('stopping', T + 1);
    assert.equal(c.state().nextCheckAt, null);
    c.feed('0 eligible', T + 2);
    assert.equal(c.state().nextCheckAt, null);
    c.feed('stopped', T + 3);
    assert.equal(c.state().nextCheckAt, null);
  });

  test('a pollSec changed between two check lines counts from the second', () => {
    let sec = 60;
    const c = cockpit({ repo, pollSec: () => sec });
    c.feed('0 eligible', T);
    sec = 300;
    assert.equal(c.state().nextCheckAt, T + 60000);
    c.feed('0 eligible', T + 60000);
    assert.equal(c.state().nextCheckAt, T + 60000 + 300000);
  });

  test('a pollSec given as a number works too', () => {
    const c = cockpit({ repo, pollSec: 120 });
    c.feed('0 eligible', T);
    assert.equal(c.state().nextCheckAt, T + 120000);
  });

  test('without a pollSec there is no next check, and the same check line changes nothing', () => {
    const c = fresh([['0 eligible', T]]);
    assert.equal(c.state().nextCheckAt, null);
    assert.equal(c.feed('0 eligible', T + 1), false);
  });
});

describe('a target in front of the line (one factory, several targets)', () => {
  test('the lines of a run are read as without the target, and the run keeps it', () => {
    const c = fresh([
      ['job-search #12 implement started (Fix)', 1], ['job-search #12 implement session started', 2], ['job-search #12 implement step: npm test', 3],
      ['job-search #12 implement session ended · 1 turn · 5s · 812 in · 40 out', 4], ['job-search #12 factory step: checks', 5],
      ['job-search #12 checks failed, starting a fix session', 6], ['job-search #12 implement parked: no', 7],
    ]);
    const r = run(c);
    assert.deepEqual([r.target, r.stage, r.title, r.status, r.end, r.sessions, r.tokensIn], ['job-search', 'implement', 'Fix', 'parked', 'no', 1, 812]);
    assert.deepEqual(r.steps.map((s) => [s.name, s.failed]), [['implement', false], ['checks', true]]);
  });

  test('#12 running in two targets is two runs, and each line goes to its own target\'s run', () => {
    const c = fresh([
      ['web #12 implement started (Fix web)', 1], ['api #12 explore started (Fix api)', 2],
      ['api #12 explore step: reading', 3], ['web #12 implement parked: no', 4],
    ]);
    const runs = c.state().runs.map((r) => [r.target, r.issue, r.stage, r.status, r.step]);
    assert.deepEqual(runs, [['api', 12, 'explore', 'running', 'reading'], ['web', 12, 'implement', 'parked', null]]);
  });

  test('a run started again in another target leaves the first target\'s run as it is', () => {
    const c = fresh([['web #12 implement started (Fix)', 1], ['web #12 implement done', 2], ['api #12 implement started (Fix)', 3]]);
    assert.deepEqual(c.state().runs.map((r) => [r.target, r.status]), [['api', 'running'], ['web', 'done']]);
  });

  test('a warning about a target is kept as its text', () => {
    assert.deepEqual(fresh([['job-search warning: x is off', 1]]).state().warnings, ['x is off']);
  });

  test('a halted target is a warning that names it, why, and that the others go on', () => {
    const c = fresh([[targetHalted('web', 'git config was changed\nin two places', ['api', 'cli']), 1], [targetLeftOut('api', 'no clone', []), 2]]);
    assert.deepEqual(c.state().warnings, ['target web halted until the next start, api and cli go on: git config was changed', 'target api left out until the next start: no clone']);
  });

  test('each run has its target\'s repo, when the factory gives the repos', () => {
    const c = cockpit({ repo: '2 repos', repos: { web: 'me/web', api: 'me/api' } });
    for (const t of ['web', 'api']) c.feed(`${t} #12 implement started`, 1);
    assert.deepEqual(c.state().runs.map((r) => r.repo), ['me/web', 'me/api']);
    assert.equal('repo' in run(fresh([['web #12 implement started', 1]])), false);
  });

  test('the state names the served targets, and which target each warning is about', () => {
    const c = cockpit({ repo: '2 repos', repos: { web: 'me/web', api: 'me/api' } });
    for (const line of ['warning: local.mjs reads process.argv', 'api warning: setup runs with the full network', 'cli warning: not served']) c.feed(line, 1);
    assert.deepEqual(c.state().targets, [{ target: 'web', repo: 'me/web' }, { target: 'api', repo: 'me/api' }]);
    assert.deepEqual(c.state().warningTargets, [null, 'api', null]);
  });
});
