import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, config as defaults } from './fixtures/config.mjs';
import { recover, tick, cleanup, acquireLock, preflight, freePort, shortTitle, pollLine, loopState, stopRun, checkLock } from '../lib/loop.mjs';
import { fakeWorkspace } from './fakes/workspace.mjs';
import { fakeGh } from './fakes/gh.mjs';
import { createServer } from 'node:net';
import scorePad from './fixtures/web-app-target.mjs';
import { runItem } from '../lib/stages.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { reportMerged, clearClosedStops, tickTargets, useOwnerAccount, gitIdentity } from '../lib/loop.mjs';
import { autoMergedOnPull, pullRequest } from '../lib/comments.mjs';
import { FAKE_ROOT } from './fakes/root.mjs';

const T = '2026-11-01T10:00:00Z', T2 = '2026-11-01T11:00:00Z';
const issue = (number, o = {}) => ({
  number, kind: 'issue', title: `Issue ${number}`, body: '', author: 'dennis-brutski', bodyEditedAt: null,
  labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
  comments: [], headRef: null, headRepo: null, assignees: ['dennis-brutski'], ...o,
});
const pr = (number, issueNumber) => issue(number, {
  kind: 'pr', labels: ['agent:review'], labelEvents: [{ label: 'agent:review', actor: 'dennis-brutski', at: T }],
  headRef: `factory/issue-${issueNumber}`, headRepo: 'example/web-app',
});

function fakes(o = {}) {
  const d = { started: [], comments: [], labelsAdded: [], labelsRemoved: [], removed: [], logs: [] };
  d.deps = {
    cfg: config, root: FAKE_ROOT, log: (m) => d.logs.push(m),
    runItem: async (item, stage, port) => { d.started.push({ n: item.number, stage, port }); await (o.hold ?? Promise.resolve()); return { outcome: 'done' }; },
    gh: {
      listCandidates: async () => { if (o.listFails) throw new Error('GitHub is down'); return o.candidates ?? []; },
      openIssueNumbers: async () => [],
      addLabel: async (c, n, l) => { d.labelsAdded.push(`${n}:${l}`); },
      removeLabel: async (c, n, l) => { d.labelsRemoved.push(`${n}:${l}`); },
      comment: async (c, n, b) => { d.comments.push(`${n}:${b}`); },
      isFinished: async (c, n) => (o.finished ?? []).includes(n),
      authenticatedLogin: async () => o.login ?? 'dennis-brutski',
    },
    ws: fakeWorkspace({ listWorktrees: async () => o.worktrees ?? [], removeWorktree: async (n) => { d.removed.push(n); } }),
    run: async (cmd) => ({ code: (o.failing ?? []).includes(cmd) ? 1 : 0, stdout: o.stdout?.[cmd] ?? '', stderr: 'nope', timedOut: false }),
  };
  return d;
}

test('tick starts at most maxParallel runs, oldest first', async () => {
  const d = fakes({ candidates: [issue(9), issue(3), issue(5)] });
  const running = new Map();
  assert.deepEqual(await tick(d.deps, running), [3, 5]);
  await Promise.all(running.values());
  assert.deepEqual(d.started.map((s) => s.n), [3, 5]);
  assert.equal(d.started[0].stage, 'implement');
});
test('tick starts the highest priority first, then the lowest effort, then the oldest', async () => {
  const d = fakes({ candidates: [issue(3), issue(5, { priority: 'Low', effort: 'Low' }), issue(8, { priority: 'High', effort: 'Medium' }),
    issue(9, { priority: 'High', effort: 'Low' })] });
  const running = new Map();
  assert.deepEqual(await tick(d.deps, running), [9, 8]);
  await Promise.all(running.values());
});
test('tick starts nothing once a stop is asked for, even during its poll', async () => {
  const d = fakes({ candidates: [issue(3), issue(5)] });
  let stopping = false;
  d.deps.stopping = () => stopping;
  const list = d.deps.gh.listCandidates;
  d.deps.gh.listCandidates = async (c) => { const items = await list(c); stopping = true; return items; }; // Ctrl-C while the list call runs
  const running = new Map();
  assert.deepEqual(await tick(d.deps, running), []);
  assert.equal(running.size, 0);
  assert.deepEqual(d.started, []);
});
test('a finished run frees its slot', async () => {
  const d = fakes({ candidates: [issue(3), issue(5), issue(9)] });
  const running = new Map();
  await tick(d.deps, running);
  await Promise.all(running.values());
  assert.equal(running.size, 0);
  assert.deepEqual(await tick(d.deps, running), [3, 5]);
});
test('tick does not restart an item that is already running', async () => {
  let release; const hold = new Promise((r) => { release = r; });
  const d = fakes({ candidates: [issue(3), issue(5), issue(9)], hold });
  const running = new Map();
  assert.deepEqual(await tick(d.deps, running), [3, 5]);
  assert.deepEqual(await tick(d.deps, running), []);
  release(); await Promise.all(running.values());
});
test('an issue and its pull request never run at the same time', async () => {
  let release; const hold = new Promise((r) => { release = r; });
  const d = fakes({ candidates: [issue(1), pr(4, 1)], hold });
  const running = new Map();
  assert.deepEqual(await tick(d.deps, running), [1]);
  release(); await Promise.all(running.values());
});
test('each run gets its own e2e port', async () => {
  const d = fakes({ candidates: [issue(3), issue(5)] });
  const running = new Map();
  await tick(d.deps, running); await Promise.all(running.values());
  const [a, b] = d.started.map((s) => s.port);
  assert.ok(a && b && a !== b, `ports ${a} and ${b}`);
});
test('tick parks an edited foreign issue with a comment and starts nothing for it', async () => {
  const d = fakes({ candidates: [issue(2, { author: 'mallory', bodyEditedAt: T2 })] });
  assert.deepEqual(await tick(d.deps, new Map()), []);
  assert.equal(d.started.length, 0);
  assert.match(d.comments[0], /^2:.*edited after it was approved/s);
  assert.deepEqual(d.labelsAdded, ['2:agent:needs-human']);
});
test('tick ignores items labelled by someone else, silently', async () => {
  const d = fakes({ candidates: [issue(2, { labelEvents: [{ label: 'agent:implement', actor: 'mallory', at: T }] })] });
  assert.deepEqual(await tick(d.deps, new Map()), []);
  assert.deepEqual(d.comments, []); assert.deepEqual(d.labelsAdded, []);
});
test('tick survives a GitHub listing failure', async () => {
  const d = fakes({ listFails: true });
  assert.deepEqual(await tick(d.deps, new Map()), []);
  assert.ok(d.logs.some((l) => l.includes('GitHub is down')));
});
test('a run that throws does not take the loop down and frees its slot', async () => {
  const d = fakes({ candidates: [issue(3)] });
  d.deps.runItem = async () => { throw new Error('kaboom'); };
  const running = new Map();
  await tick(d.deps, running); await Promise.all(running.values());
  assert.equal(running.size, 0);
  assert.ok(d.logs.some((l) => l.includes('kaboom')));
});
test('recover re-queues every in-progress item', async () => {
  const d = fakes({ candidates: [issue(3, { labels: ['agent:implement', 'agent:in-progress'] }), issue(5)] });
  assert.deepEqual(await recover(d.deps), [3]);
  assert.deepEqual(d.labelsRemoved, ['3:agent:in-progress']);
});
test("recover re-queues only the in-progress issues assigned to the factory's bot", async () => {
  const inProgress = ['agent:implement', 'agent:in-progress'];
  const d = fakes({ candidates: [issue(3, { labels: inProgress, assignees: ['dennis-brutski'] }),
    issue(4, { labels: inProgress, assignees: ['tim-factory'] }), issue(6, { labels: inProgress, assignees: [] })] });
  assert.deepEqual(await recover(d.deps), [3]);
  assert.deepEqual(d.labelsRemoved, ['3:agent:in-progress']);
});
test("tick leaves an issue assigned to another bot, or to nobody, alone and says why once", async () => {
  const d = fakes({ candidates: [issue(3, { assignees: ['tim-factory'] }), issue(4, { assignees: [] }), issue(5, { assignees: ['dennis-brutski'] })] });
  const state = loopState();
  assert.deepEqual(await tick(d.deps, new Map(), state), [5]);
  assert.deepEqual(d.logs.filter((l) => l.includes('not assigned')), ['#3 not assigned to dennis-brutski', '#4 not assigned to dennis-brutski']);
  await tick(d.deps, new Map(), state);
  assert.equal(d.logs.filter((l) => l.includes('not assigned')).length, 2);
  assert.deepEqual(d.labelsAdded, []);
  assert.deepEqual(d.comments, []);
});
test('parked item is not picked up again on the next tick', async () => {
  const d = fakes({ candidates: [issue(3, { labels: ['agent:implement', 'agent:needs-human'] })] });
  assert.deepEqual(await tick(d.deps, new Map()), []);
  assert.deepEqual(d.comments, []);
});
test('a run that does not start is labelled before it is commented on', async () => {
  const d = fakes({ candidates: [issue(3, { author: 'mallory', bodyEditedAt: T2 })] });
  const calls = [];
  d.deps.gh.addLabel = async (c, n, l) => { calls.push(`label ${l}`); };
  d.deps.gh.comment = async () => { calls.push('comment'); };
  await tick(d.deps, new Map());
  assert.deepEqual(calls, ['label agent:needs-human', 'comment']);
});
test('a failed label posts no comment, so the next poll does not repeat it', async () => {
  const d = fakes({ candidates: [issue(3, { author: 'mallory', bodyEditedAt: T2 })] });
  d.deps.gh.addLabel = async () => { throw new Error('GitHub is down'); };
  await tick(d.deps, new Map());
  assert.deepEqual(d.comments, []);
  assert.ok(d.logs.some((l) => l === '#3 could not be parked: GitHub is down'));
});
test('a failed label is not logged as parked', async () => {
  const d = fakes({ candidates: [issue(3, { author: 'mallory', bodyEditedAt: T2 })] });
  d.deps.gh.addLabel = async () => { throw new Error('GitHub is down'); };
  await tick(d.deps, new Map());
  assert.deepEqual(d.logs.filter((l) => /^#\d+ parked:/.test(l)), [], d.logs.join('\n'));
});
test('a failed comment after the label is logged', async () => {
  const d = fakes({ candidates: [issue(3, { author: 'mallory', bodyEditedAt: T2 })] });
  d.deps.gh.comment = async () => { throw new Error('GitHub is down'); };
  await tick(d.deps, new Map());
  assert.deepEqual(d.labelsAdded, ['3:agent:needs-human']);
  assert.ok(d.logs.some((l) => l === '#3 could not be parked: GitHub is down'));
});
test('cleanup removes worktrees of finished items only', async () => {
  const d = fakes({ worktrees: [1, 2, 3], finished: [1, 3] });
  await cleanup(d.deps, new Map([[3, Promise.resolve()]]));
  assert.deepEqual(d.removed, [1]);
});
test('acquireLock refuses a second holder and takes over a dead pid', () => {
  const file = join(tempDir('factory-lock-'), 'factory.lock');
  const release = acquireLock(file);
  assert.equal(readFileSync(file, 'utf8').trim(), String(process.pid));
  assert.throws(() => acquireLock(file), /already running \(pid \d+\)/);
  release();
  assert.equal(existsSync(file), false);
  writeFileSync(file, '999999999');
  acquireLock(file)();
  assert.equal(existsSync(file), false);
});
test('a live lock names the file to delete if the pid is not the factory', () => {
  const file = join(tempDir('factory-lock-'), 'factory.lock');
  const release = acquireLock(file);
  assert.throws(() => acquireLock(file), (/** @type {Error} */ e) => /already running \(pid \d+\)/.test(e.message) && e.message.includes(file));
  release();
});
test('a lock file without a pid is stale', () => {
  const file = join(tempDir('factory-lock-'), 'factory.lock');
  for (const text of ['', 'abc']) { writeFileSync(file, text); acquireLock(file)(); }
});
test('preflight passes when everything is in place', async () =>
  assert.equal(await preflight(fakes().deps), undefined));
test('preflight fails closed when the sandbox probe fails', async () =>
  assert.rejects(preflight({ ...fakes({ failing: ['bwrap'] }).deps, platform: 'linux' }), /sandbox/i));
// On Windows there is no bwrap: the factory's own account is the boundary (ADR 0014).
test('on Windows preflight does not ask for bwrap', async () => {
  const d = fakes({ failing: ['bwrap'] });
  assert.equal(await preflight({ ...d.deps, platform: 'win32' }), undefined);
});
// whoami /groups /fo csv /nh, one line per group: name, type, SID, attributes. The SIDs are the same in every language.
const STANDARD = '"Everyone","Well-known group","S-1-1-0","Mandatory group"\r\n"BUILTIN\\Users","Alias","S-1-5-32-545","Mandatory group"\r\n';
const ADMIN = STANDARD + '"BUILTIN\\Administrators","Alias","S-1-5-32-544","Group used for deny only"\r\n';
test('on Windows preflight passes for a standard account', async () =>
  assert.equal(await preflight({ ...fakes({ stdout: { whoami: STANDARD } }).deps, platform: 'win32' }), undefined));
test('on Windows preflight refuses an administrator, even unelevated', async () =>
  assert.rejects(preflight({ ...fakes({ stdout: { whoami: ADMIN } }).deps, platform: 'win32' }), /runs as an administrator.*docs\/adr\/0014/));
test('on Windows preflight refuses when the groups cannot be read', async () =>
  assert.rejects(preflight({ ...fakes({ failing: ['whoami'] }).deps, platform: 'win32' }), /whoami \/groups. failed; is Windows. own whoami first on PATH\?\): nope/));
test('elsewhere preflight does not ask for the groups', async () =>
  assert.equal(await preflight({ ...fakes({ failing: ['whoami'], stdout: { whoami: ADMIN } }).deps, platform: 'linux' }), undefined));
test('the sandbox error names the probe and points to the README, not a plan', async () => {
  const e = await preflight({ ...fakes({ failing: ['bwrap'] }).deps, platform: 'linux' }).catch((x) => x);
  assert.match(e.message, /bwrap --ro-bind \/ \/ --dev \/dev --unshare-net true/);
  assert.match(e.message, /Getting started.*README/);
  assert.doesNotMatch(e.message, /plan/i);
});
test('preflight fails when claude is missing', async () =>
  assert.rejects(preflight(fakes({ failing: ['claude'] }).deps), /claude/i));
test('preflight fails when gh is logged in as someone else', async () =>
  assert.rejects(preflight(fakes({ login: 'mallory' }).deps), /mallory/));
test('the wrong-login error points to Getting started in the README', async () =>
  assert.rejects(preflight(fakes({ login: 'mallory' }).deps), /see "Getting started" in the README/));
describe('preflight with a bot', () => {
  const withBot = (bot, owner) => {
    const d = fakes({ login: bot });
    d.deps.cfg = { ...config, bot: 'dennis-factory', botGhDir: '/home/me/.config/gh/factory' };
    d.deps.ownerGh = { authenticatedLogin: async () => owner };
    return d.deps;
  };
  test("passes when the person's gh is the owner and the bot folder's gh is the bot", async () =>
    assert.equal(await preflight(withBot('dennis-factory', 'dennis-brutski')), undefined));
  test("names the bot and its folder when the bot folder's gh is someone else", async () => {
    const e = await preflight(withBot('dennis-brutski', 'dennis-brutski')).catch((x) => x);
    assert.match(e.message, /logged in as dennis-brutski, not dennis-factory/);
    assert.match(e.message, /GH_CONFIG_DIR=\/home\/me\/\.config\/gh\/factory gh auth login/);
  });
  test("names the owner when the person's gh is someone else", async () => {
    const e = await preflight(withBot('dennis-factory', 'mallory')).catch((x) => x);
    assert.match(e.message, /gh is logged in as mallory, not dennis-brutski/);
    assert.match(e.message, /owner in local\.mjs/);
  });
});
test('a park is logged once, with every line of its reason', async () => {
  const d = fakes({ candidates: [issue(9)] });
  d.deps.runItem = async () => ({ outcome: 'parked', detail: 'touches protected files:\n- test/a.test.js\n- test/b.test.js' });
  const running = new Map();
  await tick(d.deps, running); await Promise.all(running.values());
  const parks = d.logs.filter((l) => l.includes('parked'));
  assert.equal(parks.length, 1);
  assert.ok(parks[0].includes('touches protected files:\n          - test/a.test.js\n          - test/b.test.js'), parks[0]);
});
test('lockHolder names a live holder and ignores dead or missing locks', async () => {
  const { lockHolder } = await import('../lib/loop.mjs');
  const { writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = tempDir('lock-');
  assert.equal(lockHolder(join(dir, 'none.lock')), null);
  writeFileSync(join(dir, 'live.lock'), String(process.pid));
  assert.equal(lockHolder(join(dir, 'live.lock')), process.pid);
  writeFileSync(join(dir, 'dead.lock'), '2147483646');
  assert.equal(lockHolder(join(dir, 'dead.lock')), null);
});

// tick also merges the base branch into the factory's own pull requests that conflict, without a label.
describe('conflicting pull requests', () => {
  const config = { ...defaults, repo: 'example/web-app' };
  const T = '2026-11-01T10:00:00Z';
  const issue = (number, o = {}) => ({
    number, kind: 'issue', title: `Issue ${number}`, body: '', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null, mergeable: null, assignees: ['dennis-brutski'], ...o,
  });
  const pr = (number, issueNumber, o = {}) => issue(number, {
    kind: 'pr', labels: [], labelEvents: [], headRef: `factory/issue-${issueNumber}`,
    headRepo: 'example/web-app', mergeable: 'CONFLICTING', ...o,
  });

  function fakes({ candidates = [], pulls = [], pullsFail = false, cfg = config } = {}) {
    const d = { started: [], logs: [] };
    d.deps = {
      cfg, log: (m) => d.logs.push(m),
      runItem: async (item, stage) => { d.started.push([item.number, stage]); return { outcome: 'done' }; },
      gh: {
        listCandidates: async () => candidates,
        openIssueNumbers: async () => [],
        listPullRequests: async () => { if (pullsFail) throw new Error('GitHub is down'); return pulls; },
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {},
      },
    };
    return d;
  }
  const ticked = async (d, running = new Map()) => {
    const started = await tick(d.deps, running);
    await Promise.all(running.values());
    return started;
  };

  test('a conflicting factory pull request without a label gets a merge run', async () => {
    const d = fakes({ pulls: [pr(10, 3)] });
    assert.deepEqual(await ticked(d), [10]);
    assert.deepEqual(d.started, [[10, 'merge']]);
  });
  test('a pull request that does not conflict is left alone', async () => {
    const d = fakes({ pulls: [pr(10, 3, { mergeable: 'MERGEABLE' }), pr(11, 4, { mergeable: 'UNKNOWN' })] });
    assert.deepEqual(await ticked(d), []);
  });
  test('conflict runs count towards maxParallel, oldest first', async () => {
    const d = fakes({ candidates: [issue(12)], pulls: [pr(10, 3), pr(11, 4)] });
    assert.deepEqual(await ticked(d), [10, 11]);
    assert.deepEqual(d.started, [[10, 'merge'], [11, 'merge']]);
  });
  test('a conflict run waits while its issue is running', async () => {
    const d = fakes({ pulls: [pr(10, 3)] });
    const running = new Map([[3, new Promise(() => {})]]);
    assert.deepEqual(await tick(d.deps, running), []);
    assert.deepEqual(d.started, []);
  });
  test('a pull request and its issue in the same tick share one slot', async () => {
    const d = fakes({ candidates: [issue(3)], pulls: [pr(10, 3)] });
    assert.deepEqual(await ticked(d), [3]);
  });
  test('a labelled pull request that also conflicts starts once, by its label', async () => {
    const merge = pr(10, 3, { labels: ['agent:merge'], labelEvents: [{ label: 'agent:merge', actor: 'dennis-brutski', at: T }] });
    const review = pr(11, 4, { labels: ['agent:review'], labelEvents: [{ label: 'agent:review', actor: 'dennis-brutski', at: T }] });
    const d = fakes({ candidates: [merge, review], pulls: [merge, review], cfg: { ...config, maxParallel: 5 } });
    assert.deepEqual(await ticked(d), [10, 11]);
    assert.deepEqual(d.started, [[10, 'merge'], [11, 'review']]);
  });
  test('a pull request listing failure is logged and labelled runs still start', async () => {
    const d = fakes({ candidates: [issue(3)], pullsFail: true });
    assert.deepEqual(await ticked(d), [3]);
    assert.ok(d.logs.some((l) => /could not list pull requests: GitHub is down/.test(l)));
  });
});

// tick turns auto-merge off on the factory's own pull requests whose CI failed, and parks them.
describe('failed CI under auto-merge', () => {
  const cfg = { ...defaults, repo: 'example/web-app' };
  const URL = 'https://github.com/example/web-app/pull/10', RUN = 'https://github.com/example/web-app/actions/runs/7';
  const pull = (o = {}) => issue(10, {
    kind: 'pr', labels: [], labelEvents: [], headRef: 'factory/issue-3', headRepo: 'example/web-app', mergeable: 'MERGEABLE',
    url: URL, autoMerge: true, ci: { state: 'FAILURE', failedUrl: RUN }, ...o,
  });

  function fakes(pulls, { disableFails = false, labelFails = false } = {}) {
    const d = { calls: [], logs: [], started: [] };
    d.deps = {
      cfg, log: (m) => d.logs.push(m),
      runItem: async (item, stage) => { d.started.push([item.number, stage]); return { outcome: 'done' }; },
      gh: {
        listCandidates: async () => [], openIssueNumbers: async () => [], listPullRequests: async () => pulls,
        disableAutoMerge: async (_, n) => {
          d.calls.push(['disableAutoMerge', n]);
          if (disableFails) throw new Error('GitHub is down');
          for (const p of pulls) if (p.number === n) p.autoMerge = false;
        },
        comment: async (_, n, body) => d.calls.push(['comment', n, body]),
        addLabel: async (_, n, l) => {
          d.calls.push(['addLabel', n, l]);
          if (labelFails) throw new Error('GitHub is down');
        },
        removeLabel: async () => {},
      },
    };
    return d;
  }

  test('a factory pull request on auto-merge whose CI failed gets auto-merge off, the comment and the label, once', async () => {
    const d = fakes([pull()]);
    const running = new Map();
    await tick(d.deps, running);
    await tick(d.deps, running);
    assert.deepEqual(d.calls.map((c) => c.slice(0, 2)), [['addLabel', 10], ['disableAutoMerge', 10], ['comment', 10]]);
    const body = d.calls[2][2];
    assert.match(body, /^🏭 \*\*Factory stopped \(CI\)\.\*\*/);
    assert.ok(body.includes(URL) && body.includes(RUN) && body.includes('agent:review'), body);
    assert.equal(d.calls[0][2], 'agent:needs-human');
    assert.deepEqual(d.logs.filter((l) => /CI failed/.test(l)), [`#3 parked: CI failed on ${URL}; auto-merge is off`]);
    assert.deepEqual(d.started, []);
  });
  for (const [name, o] of [['pending CI', { ci: { state: 'PENDING', failedUrl: null } }], ['passing CI', { ci: { state: 'SUCCESS', failedUrl: null } }],
    ['no checks', { ci: null }], ['auto-merge off', { autoMerge: false }]])
    test(`${name} is left alone`, async () => {
      const d = fakes([pull(o)]);
      await tick(d.deps, new Map());
      assert.deepEqual(d.calls, []);
    });
  test('a pull request whose issue is running is left for a later poll', async () => {
    const d = fakes([pull()]);
    await tick(d.deps, new Map([[3, new Promise(() => {})]]));
    assert.deepEqual(d.calls, []);
  });
  test('a failed CI pull request that also conflicts is parked, not merged, on the same poll', async () => {
    const d = fakes([pull({ mergeable: 'CONFLICTING' })]);
    const running = new Map();
    await tick(d.deps, running);
    await Promise.all(running.values());
    assert.deepEqual(d.started, []);
    assert.equal(d.calls.length, 3);
  });
  for (const label of ['agent:review', 'agent:merge'])
    test(`a failed CI pull request labelled ${label} is parked, not run, on the same poll`, async () => {
      const pr = pull({ labels: [label] });
      const d = fakes([pr]);
      d.deps.gh.listCandidates = async () => [{ ...pr }];
      d.deps.classify = () => ({ action: 'run', stage: label === 'agent:review' ? 'rework' : 'merge' });
      const running = new Map();
      await tick(d.deps, running);
      await Promise.all(running.values());
      assert.deepEqual(d.started, []);
      assert.deepEqual(d.calls.map((c) => c.slice(0, 2)), [['addLabel', 10], ['disableAutoMerge', 10], ['comment', 10]]);
    });
  /** @type {[string, { disableFails?: boolean, labelFails?: boolean }][]} */
  const parkFailures = [['the label cannot be added', { labelFails: true }], ['auto-merge cannot be turned off', { disableFails: true }]];
  for (const [failure, o] of parkFailures) {
    test(`when ${failure}, a failed CI pull request that also conflicts is not run on the same poll`, async () => {
      const d = fakes([pull({ mergeable: 'CONFLICTING' })], o);
      const running = new Map();
      await tick(d.deps, running);
      await Promise.all(running.values());
      assert.deepEqual(d.started, []);
    });
    test(`when ${failure}, a failed CI pull request labelled agent:review is not run on the same poll`, async () => {
      const pr = pull({ labels: ['agent:review'] });
      const d = fakes([pr], o);
      d.deps.gh.listCandidates = async () => [{ ...pr }];
      d.deps.classify = () => ({ action: 'run', stage: 'rework' });
      const running = new Map();
      await tick(d.deps, running);
      await Promise.all(running.values());
      assert.deepEqual(d.started, []);
    });
  }
  test('when the label cannot be added to a failed CI pull request, no comment is posted and the failure is logged', async () => {
    const d = fakes([pull()], { labelFails: true });
    await tick(d.deps, new Map());
    assert.deepEqual(d.calls.map((c) => c.slice(0, 2)), [['addLabel', 10]]);
    assert.ok(d.logs.includes('#3 could not be parked: GitHub is down'), d.logs.join('\n'));
  });
  test('when the label fails on one poll and works on the next, the next poll parks the pull request once', async () => {
    const d = fakes([pull()]);
    const addLabel = d.deps.gh.addLabel;
    let fails = 1;
    d.deps.gh.addLabel = async (cfg, n, l) => {
      if (fails-- > 0) { d.calls.push(['addLabel', n, l]); throw new Error('GitHub is down'); }
      return addLabel(cfg, n, l);
    };
    const running = new Map();
    await tick(d.deps, running);
    await tick(d.deps, running);
    await tick(d.deps, running);
    assert.deepEqual(d.calls.map((c) => c.slice(0, 2)), [['addLabel', 10], ['addLabel', 10], ['disableAutoMerge', 10], ['comment', 10]]);
    assert.deepEqual(d.started, []);
  });
  test('when the label cannot be added to a failed CI pull request, it is not logged as parked', async () => {
    const d = fakes([pull()], { labelFails: true });
    await tick(d.deps, new Map());
    assert.deepEqual(d.logs.filter((l) => /^#\d+ parked:/.test(l)), [], d.logs.join('\n'));
  });
  test('when the comment cannot be posted on a failed CI pull request, it is not logged as parked', async () => {
    const d = fakes([pull()]);
    d.deps.gh.comment = async () => { throw new Error('GitHub is down'); };
    await tick(d.deps, new Map());
    assert.deepEqual(d.logs.filter((l) => l.includes('parked')), ['#3 could not be parked: GitHub is down'], d.logs.join('\n'));
  });
  test('when auto-merge cannot be turned off, nothing is posted and the next poll tries again', async () => {
    const d = fakes([pull()], { disableFails: true });
    await tick(d.deps, new Map());
    await tick(d.deps, new Map());
    assert.deepEqual(d.calls.map((c) => c.slice(0, 2)), [['addLabel', 10], ['disableAutoMerge', 10], ['addLabel', 10], ['disableAutoMerge', 10]]);
    assert.ok(d.logs.some((l) => l === '#3 could not turn auto-merge off: GitHub is down'), d.logs.join('\n'));
    assert.deepEqual(d.logs.filter((l) => /^#\d+ parked:/.test(l)), [], d.logs.join('\n'));
  });
});

describe('free port', () => {
  const issue = (number) => ({
    number, kind: 'issue', title: `Issue ${number}`, body: '', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null, assignees: ['dennis-brutski'],
  });
  const canBind = (port) => new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, () => s.close(() => resolve(true)));
  });

  test('freePort returns a port that can be bound', async () => {
    const port = await freePort();
    assert.ok(Number.isInteger(port) && port > 0, `port ${port}`);
    assert.ok(await canBind(port), `port ${port} is not free`);
  });
  test('runs whose slots differ by 500 get different free ports in the same tick', async () => {
    const started = [];
    const deps = {
      cfg: { ...config, maxParallel: 2 }, log: () => {},
      gh: { listCandidates: async () => [issue(3), issue(503)], openIssueNumbers: async () => [] },
      runItem: async (item, stage, port) => { started.push({ n: item.number, port, free: await canBind(port) }); return { outcome: 'done' }; },
    };
    const running = new Map();
    assert.deepEqual(await tick(deps, running), [3, 503]);
    await Promise.all(running.values());
    const [a, b] = started;
    assert.ok(a.port && b.port && a.port !== b.port, `ports ${a.port} and ${b.port}`);
    assert.ok(a.free && b.free, 'each port can be bound');
  });
});

describe('pull request tags', () => {
  const T = '2026-11-01T10:00:00Z';
  const pr = (number, headRef) => ({
    number, kind: 'pr', title: `PR ${number}`, body: '', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:review'], labelEvents: [{ label: 'agent:review', actor: 'dennis-brutski', at: T }],
    comments: [{ author: 'dennis-brutski', body: 'is this right?', at: '2026-11-02T10:00:00Z' }], headRef, headRepo: scorePad.repo,
  });

  async function logsOf(item, outcome = { outcome: 'done' }) {
    const logs = [];
    const deps = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: (m) => logs.push(m),
      runItem: async () => outcome,
      gh: { listCandidates: async () => [item], listPullRequests: async () => [], openIssueNumbers: async () => [], addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {} },
      ws: fakeWorkspace({}),
    };
    const running = new Map();
    await tick(deps, running);
    await Promise.all(running.values());
    return logs;
  }

  test('lines about a factory pull request carry its issue number and name the pull request', async () => {
    const logs = await logsOf(pr(12, 'factory/issue-4'));
    assert.deepEqual(logs, ['#4 review started on PR #12 (PR 12)', '#4 review done']);
  });

  async function sessionLogsOf(item) {
    const logs = [];
    const deps = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: (m) => logs.push(m),
      gh: fakeGh({ addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {} }),
      ws: fakeWorkspace({}),
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async () => ({ ok: false, reason: 'boom' }),
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
    };
    const r = await runItem(item, 'review', deps, 1);
    logs.push(`outcome: ${r.outcome} ${r.detail ?? ''}`);
    return logs;
  }

  test('session lines about a factory pull request carry its issue number', async () => {
    const logs = await sessionLogsOf(pr(12, 'factory/issue-4'));
    assert.ok(logs.includes('#4 rework session started'), logs.join('\n'));
    for (const l of logs.slice(0, -1)) assert.match(l, /^#4 /);
  });

  test('a pull request that is not on a factory branch is tagged with its own number', async () => {
    const logs = await sessionLogsOf(pr(12, 'feature/x'));
    assert.ok(logs.includes('#12 rework session started'), logs.join('\n'));
    for (const l of logs.slice(0, -1)) assert.match(l, /^#12 /);
  });

  function tickDeps(item, o = {}) {
    const logs = [];
    const deps = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: (m) => logs.push(m),
      runItem: async () => ({ outcome: 'done' }),
      gh: { listCandidates: async () => [item], listPullRequests: async () => [], openIssueNumbers: async () => [], addLabel: async () => {},
        /** @type {(c: unknown, n: number, l: string) => Promise<void>} */ removeLabel: async () => {}, comment: async () => {} },
      ws: fakeWorkspace({}),
      ...o,
    };
    return { deps, logs };
  }

  test('a parked factory pull request is logged with its issue number', async () => {
    const { deps, logs } = tickDeps(pr(12, 'factory/issue-4'), { classify: () => ({ action: 'park', reason: 'needs a look' }) });
    await tick(deps, new Map());
    assert.deepEqual(logs, ['#4 parked: needs a look']);
  });

  test('a factory pull request that cannot be parked is logged with its issue number', async () => {
    const { deps, logs } = tickDeps(pr(12, 'factory/issue-4'), { classify: () => ({ action: 'park', reason: 'needs a look' }) });
    deps.gh.comment = async () => { throw new Error('GitHub is down'); };
    await tick(deps, new Map());
    assert.deepEqual(logs, ['#4 could not be parked: GitHub is down', '#4 parked: needs a look']);
  });

  test('a crashed run on a factory pull request is logged with its issue number', async () => {
    const { deps, logs } = tickDeps(pr(12, 'factory/issue-4'), { runItem: async () => { throw new Error('kaboom'); } });
    const running = new Map();
    await tick(deps, running);
    await Promise.all(running.values());
    assert.deepEqual(logs, ['#4 review started on PR #12 (PR 12)', '#4 review crashed: kaboom']);
  });

  test('an orphaned factory pull request is re-queued under its issue number', async () => {
    const orphan = { ...pr(12, 'factory/issue-4'), labels: ['agent:review', config.states.inProgress] };
    const removed = [];
    const { deps, logs } = tickDeps(orphan);
    deps.gh.removeLabel = async (c, n, l) => { removed.push(`${n}:${l}`); };
    assert.deepEqual(await recover(deps), [12]);
    assert.deepEqual(removed, [`12:${config.states.inProgress}`]);
    assert.deepEqual(logs, ['#4 re-queued after an interrupted run']);
  });
});

describe('issue titles', () => {
  test('shortTitle removes control characters and escape codes', () => {
    assert.equal(shortTitle('Fix\x00 the\x07 \x1b[31mbug\x1b[0m\x7f'), 'Fix the [31mbug[0m');
  });

  test('shortTitle removes a control character inside a word', () => {
    assert.equal(shortTitle('a\x1bb\x00c'), 'abc');
  });

  test('shortTitle collapses whitespace and trims', () => {
    assert.equal(shortTitle('  Fix \t the\n\n  bug  '), 'Fix the bug');
  });

  test('shortTitle cuts a long title to 80 characters with …', () => {
    const t = shortTitle('a'.repeat(100));
    assert.equal(t.length, 80);
    assert.equal(t, `${'a'.repeat(79)}…`);
    assert.equal(shortTitle('b'.repeat(80)), 'b'.repeat(80));
  });

  test('shortTitle of no title is empty', () => {
    assert.equal(shortTitle(undefined), '');
    assert.equal(shortTitle(' \x1b '), '');
  });

  const T = '2026-11-01T10:00:00Z';
  const issue = (number, o = {}) => ({
    number, kind: 'issue', title: '', body: '', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null, assignees: ['dennis-brutski'], ...o,
  });

  async function startLog(item) {
    const logs = [];
    const running = new Map();
    await tick({
      cfg: config, log: (m) => logs.push(m),
      runItem: async () => ({ outcome: 'done' }),
      gh: { listCandidates: async () => [item], openIssueNumbers: async () => [] },
    }, running);
    await Promise.all(running.values());
    return logs.find((l) => l.includes('started'));
  }

  test('the start line names the issue title', async () => {
    assert.equal(await startLog(issue(3, { title: 'Fix the bug' })), '#3 implement started (Fix the bug)');
  });

  test('the start line stays as it was without a title', async () => {
    assert.equal(await startLog(issue(3, { title: '' })), '#3 implement started');
    assert.equal(await startLog(issue(3, { title: undefined })), '#3 implement started');
  });

  test('shortTitle counts and cuts by code points, not UTF-16 units', () => {
    assert.equal(shortTitle(`${'a'.repeat(78)}😀😀😀`), `${'a'.repeat(78)}😀…`);
    assert.equal(shortTitle(`${'a'.repeat(78)}😀😀`), `${'a'.repeat(78)}😀😀`);
  });
});

// After each poll the check line says how many run, or that the factory waits, with the account's plan usage.
describe('check line', () => {
  const plan = async () => ({ fiveHour: 54, week: 92 });

  test('runs going on: how many, then the plan usage', async () => {
    assert.equal(await pollLine({ cfg: config, planUsage: plan }, 2, 0), '2 running · plan 5h 54% · week 92%');
  });

  test('nothing running and nothing started: 0 eligible, then the plan usage', async () => {
    assert.equal(await pollLine({ cfg: config, planUsage: plan }, 0, 0), '0 eligible · plan 5h 54% · week 92%');
  });

  test('a poll that only started runs that already finished logs nothing', async () => {
    let calls = 0;
    assert.equal(await pollLine({ cfg: config, planUsage: async () => { calls++; return null; } }, 0, 1), null);
    assert.equal(calls, 0);
  });

  test('no plan part when the lookup gives nothing, fails, or is not there', async () => {
    for (const planUsage of [async () => null, async () => { throw new Error('x'); }, () => { throw new Error('y'); }, undefined])
      assert.equal(await pollLine({ cfg: config, planUsage }, 1, 0), '1 running');
  });

  test('no plan lookup on a local run', async () => {
    let calls = 0;
    const line = await pollLine({ cfg: { ...config, localRun: true }, planUsage: async () => { calls++; return { fiveHour: 1, week: 1 }; } }, 1, 0);
    assert.equal(line, '1 running');
    assert.equal(calls, 0);
  });

  // 03:40 local time, today; the wait's clock reads 03:35.
  const at = (h, m) => new Date(2026, 11, 1, h, m).getTime();
  const pause = () => ({ until: at(3, 40), told: new Set() });

  test('during a usage-limit wait, nothing running: 0 eligible, then the wait and its reset time', async () => {
    const line = await pollLine({ cfg: config, planUsage: plan, now: () => at(3, 35) }, 0, 0, { ...loopState(), pause: pause() });
    assert.equal(line, '0 eligible · usage limit until 03:40 · plan 5h 54% · week 92%');
  });

  test('during a usage-limit wait with runs going: the running count, then the wait', async () => {
    const line = await pollLine({ cfg: config, planUsage: plan, now: () => at(3, 35) }, 1, 0, { ...loopState(), pause: pause() });
    assert.equal(line, '1 running · usage limit until 03:40 · plan 5h 54% · week 92%');
  });

  test('during a usage-limit wait that resets on another day: the date and the time', async () => {
    const line = await pollLine({ cfg: config, now: () => at(3, 35) }, 0, 0, { ...loopState(), pause: { until: new Date(2026, 11, 3, 9, 5).getTime(), told: new Set() } });
    assert.equal(line, '0 eligible · usage limit until 2026-12-03 09:05');
  });

  test('after the wait ends, the line is 0 eligible again', async () => {
    assert.equal(await pollLine({ cfg: config, now: () => at(3, 41) }, 0, 0, { ...loopState(), pause: pause() }), '0 eligible');
    assert.equal(await pollLine({ cfg: config, now: () => at(3, 35) }, 0, 0, loopState()), '0 eligible');
  });
});

describe('issues that depend on others', () => {
  const waiting = issue(160, { body: '## Depends on\n\n- #151\n- #152\n' });
  function deps(open) {
    const d = { started: [], logs: [], state: loopState() };
    d.deps = {
      cfg: config, log: (m) => d.logs.push(m),
      runItem: async (item) => { d.started.push(item.number); return { outcome: 'done' }; },
      gh: { listCandidates: async () => [waiting], listPullRequests: async () => [], openIssueNumbers: async () => open() },
    };
    return d;
  }
  const ticked = async (d, running = new Map()) => { const s = await tick(d.deps, running, d.state); await Promise.all(running.values()); return s; };

  test('an issue waits while an issue it depends on is open, then runs', async () => {
    let open = [151, 152, 160];
    const d = deps(() => open);
    assert.deepEqual(await ticked(d), []);
    open = [160];
    assert.deepEqual(await ticked(d), [160]);
  });

  test('the wait is logged once per waiting spell, not on every poll', async () => {
    let open = [151, 152, 160];
    const d = deps(() => open);
    await ticked(d); await ticked(d);
    open = [152, 160];
    await ticked(d);
    assert.deepEqual(d.logs, ['#160 waits for #151, #152']);
    open = [160];
    await ticked(d);
    open = [151, 160];
    await ticked(d);
    assert.deepEqual(d.logs.filter((l) => l.includes('waits')), ['#160 waits for #151, #152', '#160 waits for #151']);
  });

  test('when the open issues cannot be listed, an issue with dependencies waits', async () => {
    const d = deps(() => { throw new Error('GitHub is down'); });
    assert.deepEqual(await ticked(d), []);
    assert.deepEqual(d.logs, ['could not list open issues: GitHub is down', '#160 waits for #151, #152']);
  });
});

// A run that stops at the Claude plan's usage limit: no new runs until the reset, then the waiting items run again.
describe('usage limit', () => {
  const NOW = Date.parse('2026-11-30T12:00:00Z');
  const ticked = async (d, running) => { const s = await tick(d.deps, running, d.state); await Promise.all(running.values()); return s; };
  // fakes() whose runItem answers from `answers` (one per run, then 'done'), with a clock the test moves.
  function limited(answers, o = {}) {
    const d = Object.assign(fakes(o), { state: loopState() }), clock = { now: NOW };
    d.deps.now = () => clock.now;
    d.deps.runItem = async (item, stage) => { d.started.push({ n: item.number, stage }); await (o.hold?.(item.number) ?? null); return answers.shift() ?? { outcome: 'done' }; };
    return { d, clock };
  }
  const at = (type, resetsAt) => ({ outcome: 'stopped at the usage limit', limit: { type, resetsAt } });

  test('after a usage-limit stop nothing starts until the reset, then the same issue runs again', async () => {
    const reset = NOW + 2 * 3600_000;
    const { d, clock } = limited([at('five_hour', reset)], { candidates: [issue(3), issue(5)], hold: (n) => (n === 5 ? new Promise((r) => setTimeout(r, 5)) : null) });
    const running = new Map();
    assert.deepEqual(await ticked(d, running), [3, 5]); // 5 was already going: it keeps going
    assert.deepEqual(d.started.map((s) => s.n), [3, 5]);
    clock.now = reset - 1;
    assert.deepEqual(await ticked(d, running), []);
    clock.now = reset;
    assert.deepEqual(await ticked(d, running), [3, 5]);
    assert.deepEqual(d.started.map((s) => s.n), [3, 5, 3, 5]);
  });

  test('the wait is said once: one terminal line, one comment on each waiting item', async () => {
    const reset = new Date(2026, 11, 3, 9, 5).getTime();
    const { d } = limited([at('seven_day', reset), at('seven_day', reset)], { candidates: [issue(3), issue(5)] });
    const running = new Map();
    await ticked(d, running);
    await ticked(d, running);
    assert.deepEqual(d.logs.filter((l) => l.includes('waiting until')), ['usage limit reached; waiting until 2026-12-03 09:05']);
    assert.deepEqual(d.comments.map((c) => c.split(':')[0]), ['3', '5']);
    assert.match(d.comments[0], /usage limit/);
    assert.match(d.comments[0], /2026-12-03 09:05/);
    assert.deepEqual(d.labelsAdded, []);
  });

  test('the wait line is the factory\'s: it goes to factoryLog, not to the target\'s log', async () => {
    const { d } = limited([at('seven_day', new Date(2026, 11, 3, 9, 5).getTime())], { candidates: [issue(3)] });
    const factory = [];
    await ticked({ ...d, deps: { ...d.deps, factoryLog: (m) => factory.push(m) } }, new Map());
    assert.deepEqual(factory, ['usage limit reached; waiting until 2026-12-03 09:05']);
    assert.deepEqual(d.logs.filter((l) => l.includes('waiting until')), []);
  });

  test('the weekly limit without its own reset time waits for the plan lookup\'s weekly reset', async () => {
    const week = NOW + 3 * 24 * 3600_000;
    const { d, clock } = limited([at('seven_day', null)], { candidates: [issue(3)] });
    d.deps.planUsage = async () => ({ fiveHour: 10, fiveHourResetsAt: NOW + 3600_000, week: 100, weekResetsAt: week });
    const running = new Map();
    await ticked(d, running);
    clock.now = NOW + 2 * 3600_000; // after the five-hour reset
    assert.deepEqual(await ticked(d, running), []);
    clock.now = week;
    assert.deepEqual(await ticked(d, running), [3]);
  });

  test('without any reset time it tries again after 60 minutes', async () => {
    const { d, clock } = limited([at(null, null)], { candidates: [issue(3)] });
    d.deps.planUsage = async () => { throw new Error('offline'); };
    const running = new Map();
    await ticked(d, running);
    clock.now = NOW + 59 * 60_000;
    assert.deepEqual(await ticked(d, running), []);
    clock.now = NOW + 60 * 60_000;
    assert.deepEqual(await ticked(d, running), [3]);
  });

  test('a limit still there after the wait starts a new wait, said again', async () => {
    const first = NOW + 3600_000, second = NOW + 5 * 3600_000;
    const { d, clock } = limited([at('five_hour', first), at('seven_day', second)], { candidates: [issue(3)] });
    const running = new Map();
    await ticked(d, running);
    clock.now = first;
    assert.deepEqual(await ticked(d, running), [3]);
    clock.now = second - 1;
    assert.deepEqual(await ticked(d, running), []);
    assert.equal(d.logs.filter((l) => l.startsWith('usage limit reached; waiting until')).length, 2);
    assert.equal(d.comments.length, 2);
  });

  test('a later reset from a run still going makes the wait longer', async () => {
    const soon = NOW + 3600_000, later = NOW + 5 * 3600_000;
    const { d, clock } = limited([at('five_hour', soon), at('seven_day', later)], { candidates: [issue(3), issue(5)], hold: (n) => (n === 5 ? new Promise((r) => setTimeout(r, 5)) : null) });
    const running = new Map();
    await ticked(d, running);
    clock.now = soon;
    assert.deepEqual(await ticked(d, running), []);
    clock.now = later;
    assert.deepEqual(await ticked(d, running), [3, 5]);
  });

  test('loopState starts with no wait and no waiting issues', () => {
    assert.deepEqual(loopState(), { pause: null, waiting: new Set(), others: new Set() });
  });

  test('the wait and the waiting issues are kept in the loop state, never in deps', async () => {
    const reset = NOW + 3600_000;
    const { d } = limited([at('five_hour', reset)], { candidates: [issue(3), issue(160, { body: '## Depends on\n\n- #151\n' })] });
    d.deps.gh.openIssueNumbers = async () => [151, 3, 160];
    const keys = Object.keys(d.deps).sort();
    await ticked(d, new Map());
    assert.deepEqual(Object.keys(d.deps).sort(), keys);
    assert.equal(d.state.pause.until, reset);
    assert.deepEqual([...d.state.pause.told], [3]);
    assert.deepEqual([...d.state.waiting], [160]);
  });

  test('parks still happen while it waits', async () => {
    const { d } = limited([at('five_hour', NOW + 3600_000)], { candidates: [issue(3)] });
    const running = new Map();
    await ticked(d, running);
    d.deps.gh.listCandidates = async () => [issue(3), issue(7, { author: 'mallory', bodyEditedAt: T2 })];
    assert.deepEqual(await ticked(d, running), []);
    assert.ok(d.labelsAdded.includes('7:agent:needs-human'));
  });
});

describe('reportMerged', () => {
  const handOff = { author: 'dennis-brutski', body: autoMergedOnPull({ reviewed: 'clean', lines: 3 }), at: T };
  const at = new Date(2026, 10, 30, 22, 24).toISOString();
  const merged = (number, o = {}) => ({ number, headRef: `factory/issue-${number - 10}`, cross: false, mergeCommit: 'abc1234def', mergedAt: at, comments: [handOff], ...o });
  // A fake GitHub that keeps the comments it is given, so the next poll sees them.
  function withMerged(prs) {
    const d = fakes();
    d.deps.gh.listMergedPullRequests = async () => prs;
    d.deps.gh.comment = async (c, n, body) => { d.comments.push(`${n}:${body}`); prs.find((p) => p.number === n).comments.push({ author: 'dennis-brutski', body, at }); };
    return d;
  }

  test('a merged factory pull request handed to auto-merge gets one merged comment; the next poll posts nothing more', async () => {
    const d = withMerged([merged(12)]);
    await reportMerged(d.deps);
    assert.deepEqual(d.comments, ['12:🏭 **Merged by auto-merge**\n\nMerged as abc1234 at 2026-11-30 22:24.']);
    assert.ok(d.logs.includes('#2 merged by auto-merge as abc1234'), d.logs.join('\n'));
    await reportMerged(d.deps);
    assert.equal(d.comments.length, 1);
  });
  test('a pull request merged by hand gets nothing', async () => {
    const d = withMerged([merged(12, { comments: [{ author: 'dennis-brutski', body: pullRequest('https://github.com/a/b/pull/12'), at: T }] })]);
    await reportMerged(d.deps);
    assert.deepEqual(d.comments, []);
  });
  test('a pull request not from a factory branch, or from a fork, gets nothing', async () => {
    const d = withMerged([merged(12, { headRef: 'feature/x' }), merged(13, { cross: true })]);
    await reportMerged(d.deps);
    assert.deepEqual(d.comments, []);
  });
  test('a failed list is logged and the poll goes on', async () => {
    const d = fakes();
    d.deps.gh.listMergedPullRequests = async () => { throw new Error('GitHub is down'); };
    await reportMerged(d.deps);
    assert.ok(d.logs.includes('could not list merged pull requests: GitHub is down'), d.logs.join('\n'));
  });
  test('a failed comment is logged and the other pull requests still get theirs', async () => {
    const d = withMerged([merged(12), merged(13)]);
    const post = d.deps.gh.comment;
    d.deps.gh.comment = async (c, n, body) => { if (n === 12) throw new Error('GitHub is down'); await post(c, n, body); };
    await reportMerged(d.deps);
    assert.deepEqual(d.comments.map((x) => x.split(':')[0]), ['13']);
    assert.ok(d.logs.includes('#2 could not say it merged: GitHub is down'), d.logs.join('\n'));
  });
});

describe('clearClosedStops', () => {
  function withClosed(numbers) {
    const d = fakes();
    d.deps.gh.closedWithLabel = async (c, label) => { d.listed = label; return numbers; };
    return d;
  }

  test('closed items with agent:needs-human lose the label, each with a log line', async () => {
    const d = withClosed([7, 5]);
    await clearClosedStops(d.deps, new Map());
    assert.equal(d.listed, 'agent:needs-human');
    assert.deepEqual(d.labelsRemoved, ['7:agent:needs-human', '5:agent:needs-human']);
    assert.ok(d.logs.includes('#7 closed; agent:needs-human removed'), d.logs.join('\n'));
    assert.ok(d.logs.includes('#5 closed; agent:needs-human removed'), d.logs.join('\n'));
  });
  test('no closed items: no label is removed', async () => {
    const d = withClosed([]);
    await clearClosedStops(d.deps, new Map());
    assert.deepEqual(d.labelsRemoved, []);
    assert.deepEqual(d.logs, []);
  });
  test('a failed list is logged once and the poll goes on', async () => {
    const d = fakes();
    d.deps.gh.closedWithLabel = async () => { throw new Error('GitHub is down'); };
    await clearClosedStops(d.deps, new Map());
    assert.deepEqual(d.logs, ['could not list closed items with agent:needs-human: GitHub is down']);
  });
  test('a failed removal is logged and the other item still loses the label', async () => {
    const d = withClosed([7, 5]);
    const remove = d.deps.gh.removeLabel;
    d.deps.gh.removeLabel = async (c, n, l) => { if (n === 7) throw new Error('GitHub is down'); await remove(c, n, l); };
    await clearClosedStops(d.deps, new Map());
    assert.deepEqual(d.labelsRemoved, ['5:agent:needs-human']);
    assert.ok(d.logs.includes('#7 could not remove agent:needs-human: GitHub is down'), d.logs.join('\n'));
    assert.ok(d.logs.includes('#5 closed; agent:needs-human removed'), d.logs.join('\n'));
  });
  test('an item the factory is running is left alone', async () => {
    const d = withClosed([7, 5]);
    await clearClosedStops(d.deps, new Map([[7, Promise.resolve()]]));
    assert.deepEqual(d.labelsRemoved, ['5:agent:needs-human']);
  });
  test('a pull request the factory is running, kept under its issue number, is left alone', async () => {
    /** @type {(v?: unknown) => void} */
    let release = () => {};
    const review = {
      ...pr(12, 4), headRepo: scorePad.repo,
      comments: [{ author: 'dennis-brutski', body: 'is this right?', at: '2026-11-02T10:00:00Z' }],
    };
    const d = fakes({ candidates: [review], hold: new Promise((r) => { release = r; }) });
    d.deps.cfg = { ...config, ...scorePad };
    d.deps.gh.listPullRequests = async () => [];
    d.deps.gh.closedWithLabel = async () => [12, 5];
    const running = new Map();
    assert.deepEqual(await tick(d.deps, running), [12]);
    assert.ok(running.has(4), 'tick keeps the run under its issue number');
    await clearClosedStops(d.deps, running);
    release();
    await Promise.all(running.values());
    assert.deepEqual(d.labelsRemoved, ['5:agent:needs-human']);
  });
});

// gh acts as the owner when gh holds the owner's login, whatever account is active.
const ownerDeps = ({ active = 'dennis-brutski', owner = 'dennis-brutski', token = 'gho_owner', env: given = {} } = {}) => {
  const env = /** @type {Record<string, string | undefined>} */ (given);
  const calls = [];
  return {
    calls, env,
    deps: {
      cfg: { ...config, owner }, env,
      gh: { authenticatedLogin: async () => active },
      run: async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { code: token ? 0 : 1, stdout: token ? `${token}\n` : '', stderr: '' }; },
    },
  };
};
test('useOwnerAccount leaves gh alone when the active account is the owner', async () => {
  const o = ownerDeps();
  assert.equal(await useOwnerAccount(o.deps), false);
  assert.deepEqual(o.calls, []);
  assert.equal(o.env.GH_TOKEN, undefined);
});
test("useOwnerAccount takes the owner's token when another account is active", async () => {
  const o = ownerDeps({ active: 'someone-else', owner: 'Acme-Owner' });
  assert.equal(await useOwnerAccount(o.deps), true);
  assert.deepEqual(o.calls, ['gh auth token --hostname github.com --user Acme-Owner']);
  assert.equal(o.env.GH_TOKEN, 'gho_owner');
});
test('useOwnerAccount keeps a GH_TOKEN that is already set', async () => {
  const o = ownerDeps({ active: 'someone-else', env: { GH_TOKEN: 'mine' } });
  assert.equal(await useOwnerAccount(o.deps), false);
  assert.equal(o.env.GH_TOKEN, 'mine');
});
test("useOwnerAccount leaves gh alone with a bot: GH_TOKEN would go before the bot's folder", async () => {
  const o = ownerDeps({ active: 'someone-else', owner: 'Acme-Owner' });
  o.deps.cfg = { ...o.deps.cfg, bot: 'acme-factory', botGhDir: '/home/me/.config/gh/factory' };
  assert.equal(await useOwnerAccount(o.deps), false);
  assert.deepEqual(o.calls, []);
  assert.equal(o.env.GH_TOKEN, undefined);
});
test('without a login for the owner gh stays as it is, and preflight refuses', async () => {
  const o = ownerDeps({ active: 'mallory', owner: 'Acme-Owner', token: '' });
  assert.equal(await useOwnerAccount(o.deps), false);
  assert.equal(o.env.GH_TOKEN, undefined);
  const d = fakes({ login: 'mallory' });
  await assert.rejects(preflight({ ...d.deps, cfg: { ...d.deps.cfg, owner: 'Acme-Owner' } }), /mallory, not Acme-Owner/);
});
test('gitIdentity returns the identity git resolves for the target', async () => {
  const id = { GIT_AUTHOR_NAME: 'Owner', GIT_AUTHOR_EMAIL: 'o@example.invalid', GIT_COMMITTER_NAME: 'Owner', GIT_COMMITTER_EMAIL: 'o@example.invalid' };
  assert.deepEqual(await gitIdentity({ ws: { resolveIdentity: async () => id }, cfg: config }), id);
});
test('gitIdentity refuses to start when git has no identity for the target', async () => {
  for (const id of [{ GIT_AUTHOR_NAME: '', GIT_AUTHOR_EMAIL: 'o@example.invalid' }, { GIT_AUTHOR_NAME: 'Owner', GIT_AUTHOR_EMAIL: '' }])
    await assert.rejects(gitIdentity({ ws: { resolveIdentity: async () => id }, cfg: { ...config, repo: 'acme/app' } }), /no identity for acme\/app/);
});
test("preflight says how to log in the bot when its folder's gh is not logged in", async () => {
  const d = fakes();
  d.deps.cfg = { ...config, bot: 'dennis-factory', botGhDir: '/home/me/.config/gh/factory' };
  d.deps.gh.authenticatedLogin = async () => { throw new Error('gh api user failed: not logged in'); };
  d.deps.ownerGh = { authenticatedLogin: async () => 'dennis-brutski' };
  await assert.rejects(preflight(d.deps), /may not be logged in as dennis-factory: gh api user failed: not logged in.*GH_CONFIG_DIR=/);
});
test("preflight keeps the cause when the bot folder's gh fails", async () => {
  const d = fakes();
  d.deps.cfg = { ...config, bot: 'dennis-factory', botGhDir: '/home/me/.config/gh/factory' };
  d.deps.gh.authenticatedLogin = async () => { throw new Error('gh api user failed: connect ETIMEDOUT'); };
  d.deps.ownerGh = { authenticatedLogin: async () => 'dennis-brutski' };
  const e = await preflight(d.deps).catch((x) => x);
  assert.match(e.message, /connect ETIMEDOUT/);
  assert.match(e.message, /GH_CONFIG_DIR=\/home\/me\/\.config\/gh\/factory/);
});

// Several targets in one loop: one bundle per target, and shared limits, usage-limit wait and turns.
describe('several targets', () => {
  const NOW = Date.parse('2026-12-18T12:00:00Z');
  // One bundle per target, each with its own fake GitHub, workspace and runs; `hold` keeps a run going until released.
  function bundle(target, candidates, o = {}) {
    const b = { started: [], logs: [], comments: [] };
    b.bundle = {
      cfg: { ...config, target, repo: `example/${target}` }, log: (m) => b.logs.push(m), running: new Map(),
      ws: fakeWorkspace({ listWorktrees: async () => [] }),
      runItem: async (item) => { b.started.push(item.number); await (o.hold?.(item.number) ?? null); return o.answer?.(item.number) ?? { outcome: 'done' }; },
      gh: {
        listCandidates: async () => (typeof candidates === 'function' ? candidates() : candidates), listPullRequests: async () => [], openIssueNumbers: async () => [],
        comment: async (c, n, body) => { b.comments.push(`${n}:${body}`); },
      },
    };
    return b;
  }
  const shared = (o = {}) => ({ maxParallel: () => o.maxParallel ?? 2, now: () => o.clock?.now ?? NOW, factoryLog: () => {}, ...o.deps });
  const settle = (bs) => Promise.all(bs.flatMap((b) => [...b.bundle.running.values()]));
  const ticked = async (sh, bs, state) => { const s = await tickTargets(sh, bs.map((b) => b.bundle), state); await settle(bs); return s; };
  const at = (target, number) => ({ target, item: number });

  test('free slots go to the targets in turns, the one that started longest ago first', async () => {
    const a = bundle('a', [issue(1), issue(2), issue(3)]), b = bundle('b', [issue(4), issue(5), issue(6)]);
    const state = loopState(), sh = shared({ maxParallel: 1 });
    assert.deepEqual(await ticked(sh, [a, b], state), [at('a', 1)]);
    assert.deepEqual(await ticked(sh, [a, b], state), [at('b', 4)]);
    assert.deepEqual(await ticked(sh, [a, b], state), [at('a', 1)]);
  });

  test('several free slots in one poll alternate between the targets', async () => {
    const a = bundle('a', [issue(1), issue(2), issue(3)]), b = bundle('b', [issue(4), issue(5), issue(6)]);
    assert.deepEqual(await ticked(shared({ maxParallel: 3 }), [a, b], loopState()), [at('a', 1), at('b', 4), at('a', 2)]);
  });

  test('a higher priority in one target goes first, whatever the turns say', async () => {
    const a = bundle('a', [issue(1, { priority: 'Low' })]), b = bundle('b', [issue(9, { priority: 'High' })]);
    assert.deepEqual(await ticked(shared({ maxParallel: 1 }), [a, b], loopState()), [at('b', 9)]);
  });

  test('each target keeps its own order: priority, effort, age', async () => {
    const a = bundle('a', [issue(1, { priority: 'Low' }), issue(2, { priority: 'High', effort: 'High' }), issue(3, { priority: 'High', effort: 'Low' })]);
    const b = bundle('b', []);
    assert.deepEqual(await ticked(shared({ maxParallel: 2 }), [a, b], loopState()), [at('a', 3), at('a', 2)]);
  });

  test('maxParallel counts the runs of both targets, and is read on each poll', async () => {
    let release;
    const hold = new Promise((r) => { release = r; });
    const a = bundle('a', [issue(1)], { hold: () => hold }), b = bundle('b', [issue(4)]);
    let max = 1;
    const sh = shared({ deps: { maxParallel: () => max } }), state = loopState();
    assert.deepEqual(await tickTargets(sh, [a.bundle, b.bundle], state), [at('a', 1)]);
    assert.deepEqual(await tickTargets(sh, [a.bundle, b.bundle], state), []);
    max = 2;
    assert.deepEqual(await tickTargets(sh, [a.bundle, b.bundle], state), [at('b', 4)]);
    release();
    await settle([a, b]);
  });

  test('a usage-limit wait from one target starts nothing in the other until the reset', async () => {
    const reset = NOW + 3600_000, clock = { now: NOW };
    let bItems = [];
    const a = bundle('a', [issue(1)], { answer: () => ({ outcome: 'stopped at the usage limit', limit: { type: 'five_hour', resetsAt: reset } }) });
    const b = bundle('b', () => bItems);
    const sh = shared({ maxParallel: 2, clock }), state = loopState();
    assert.deepEqual(await ticked(sh, [a, b], state), [at('a', 1)]);
    a.bundle.gh.listCandidates = async () => [];
    bItems = [issue(4)];
    clock.now = reset - 1;
    assert.deepEqual(await ticked(sh, [a, b], state), []);
    clock.now = reset;
    assert.deepEqual(await ticked(sh, [a, b], state), [at('b', 4)]);
  });

  test('#12 running in one target does not stop #12 of the other from starting', async () => {
    let release;
    const hold = new Promise((r) => { release = r; });
    const a = bundle('a', [issue(12)], { hold: () => hold }), b = bundle('b', [issue(12)]);
    const sh = shared({ maxParallel: 2 }), state = loopState();
    assert.deepEqual(await tickTargets(sh, [a.bundle], state), [at('a', 12)]);
    assert.deepEqual(await tickTargets(sh, [a.bundle, b.bundle], state), [at('b', 12)]);
    assert.ok(a.bundle.running.has(12) && b.bundle.running.has(12));
    release();
    await settle([a, b]);
  });

  test('a target whose list fails is logged and the other still starts', async () => {
    const a = bundle('a', () => { throw new Error('GitHub is down'); }), b = bundle('b', [issue(4)]);
    assert.deepEqual(await ticked(shared(), [a, b], loopState()), [at('b', 4)]);
    assert.deepEqual(a.logs, ['could not list issues: GitHub is down']);
  });

  test('every target is asked at the same time: a slow list does not hold up the next one', async () => {
    let answerA;
    const aList = new Promise((r) => { answerA = r; });
    let bAsked = false;
    const a = bundle('a', () => aList), b = bundle('b', () => { bAsked = true; return [issue(4)]; });
    const poll = ticked(shared(), [a, b], loopState());
    await new Promise((r) => setImmediate(r));
    assert.ok(bAsked, "b's list is asked while a's is still going");
    answerA([issue(1)]);
    assert.deepEqual(await poll, [at('a', 1), at('b', 4)]);
  });

  test('a waiting issue is said once per target, with the same number in both', async () => {
    const waiting = issue(160, { body: '## Depends on\n\n- #151\n' });
    const a = bundle('a', [waiting]), b = bundle('b', [waiting]);
    a.bundle.gh.openIssueNumbers = b.bundle.gh.openIssueNumbers = async () => [151, 160];
    const state = loopState();
    await ticked(shared(), [a, b], state);
    await ticked(shared(), [a, b], state);
    assert.deepEqual([a.logs, b.logs], [['#160 waits for #151'], ['#160 waits for #151']]);
  });

  test('a halted target is not asked and starts nothing; the other goes on, and what it said is not said again', async () => {
    const waiting = issue(160, { body: '## Depends on\n\n- #151\n' });
    const a = bundle('a', [issue(1)]), b = bundle('b', [waiting, issue(4)]);
    b.bundle.gh.openIssueNumbers = async () => [4, 151, 160];
    const state = loopState();
    await ticked(shared(), [a, b], state);
    a.bundle.halted = () => true;
    let asked = false;
    a.bundle.gh.listCandidates = async () => { asked = true; return [issue(1)]; };
    assert.deepEqual(await ticked(shared(), [a, b], state), [at('b', 4)]);
    assert.equal(asked, false);
    assert.deepEqual(b.logs.filter((l) => /waits for/.test(l)), ['#160 waits for #151']);
  });

  test('a target that halts while the lists are read starts nothing on that poll', async () => {
    let halted = false;
    const a = bundle('a', [issue(1)]), b = bundle('b', () => { halted = true; return [issue(4)]; });
    a.bundle.halted = () => halted;
    assert.deepEqual(await ticked(shared(), [a, b], loopState()), [at('b', 4)]);
  });

  test('an error out of one target\'s poll goes to onError with its target; the other still starts', async () => {
    const a = bundle('a', [issue(1)]), b = bundle('b', [issue(4)]), seen = [];
    a.bundle.classify = () => { throw new Error('boom'); };
    const onError = (x, e) => seen.push([x.cfg.target, e.message]);
    assert.deepEqual(await ticked(shared({ deps: { onError } }), [a, b], loopState()), [at('b', 4)]);
    assert.deepEqual(seen, [['a', 'boom']]);
    await assert.rejects(ticked(shared(), [a, b], loopState()), /boom/);
  });

  test('stopRun stops a run by target and number, or by number alone when one target runs it', () => {
    const stops = [];
    const b = (target, running, has = true) => /** @type {any} */ ({ cfg: { target }, running: new Map(running.map((n) => [n, null])),
      board: { stop: (n) => { if (has) stops.push([target, n]); return has; } } });
    const all = [b('a', [1, 2]), b('b', [1]), b('c', [7], false)];
    assert.equal(stopRun(all, 1, 'b'), true);
    assert.equal(stopRun(all, 2), true);
    assert.deepEqual(stops, [['b', 1], ['a', 2]]);
    assert.deepEqual(stopRun(all, 1), ['a', 'b'], 'two targets run #1: it names them and stops none');
    assert.equal(stopRun(all, 2, 'b'), false);
    assert.equal(stopRun(all, 1, 'nope'), false);
    assert.equal(stopRun(all, 9), false);
    assert.equal(stopRun(all, 7), false, 'a run between sessions has nothing to stop');
    assert.equal(stops.length, 2);
  });
});

test('checkLock throws for a lock a running process holds, and lets a missing or stale one be', () => {
  const file = join(tempDir('factory-checklock-'), 'factory.lock');
  checkLock(file);
  writeFileSync(file, '999999999');
  checkLock(file);
  writeFileSync(file, String(process.pid));
  assert.throws(() => checkLock(file), { message: `already running (pid ${process.pid}). If that process is not the factory, delete ${file} and start again.` });
});
