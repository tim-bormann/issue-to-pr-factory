import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceLines } from '../lib/sources.mjs';
import { cockpitRoutes, targetCockpit, cockpitTargets } from '../lib/cockpit-api.mjs';
import { config } from './fixtures/config.mjs';
import { stopped, reasons } from '../lib/comments.mjs';
import { verifyBranch } from '../lib/verify.mjs';
import { BUILT_IN_FILES, BUILT_IN_DIRS } from '../lib/brakes.mjs';
import { fakeWorkspace, fakeView } from './fakes/workspace.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { readSettings, readOthers } from '../lib/settings.mjs';
import { dirname, join } from 'node:path';
import { logPath, readLog } from '../lib/sessions.mjs';
import { pullRequest, rework, mergedByAutoMerge } from '../lib/comments.mjs';
import { historyList } from '../lib/history.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { inRoot } from './fakes/root.mjs';

/** The routes with a fake board whose stop answers `running`, and the log lines they write. */
function setup(running) {
  /** @type {string[]} */
  const lines = [];
  /** @type {number[]} */
  const stops = [];
  const board = { stop: (/** @type {number} */ n) => { stops.push(n); return running; } };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: {}, gh: {}, board, log: (m) => lines.push(m), ws: {} }));
  const stop = routes['POST /api/runs/:issue/stop'];
  return { lines, stops, stop };
}

test('stop on a running session stops it, answers 200 and logs it', async () => {
  const { lines, stops, stop } = setup(true);
  const r = await stop({ params: { issue: 7 }, body: {}, query: new URLSearchParams() });
  assert.deepEqual(r, { status: 200, body: { stopped: 7 } });
  assert.deepEqual(stops, [7]);
  assert.deepEqual(lines, ['#7 cockpit: stopped']);
});

test('stop with no session running answers 409 and logs nothing', async () => {
  const { lines, stop } = setup(false);
  const r = await stop({ params: { issue: 7 }, body: {}, query: new URLSearchParams() });
  assert.deepEqual(r, { status: 409, body: { error: '#7 has no session running' } });
  assert.deepEqual(lines, []);
});

test('CockpitRoutes types each route by its answer: a wrong shape fails the type check, an error answer passes', () => {
  /** @typedef {import('../lib/cockpit-types.mjs').CockpitRoutes} CockpitRoutes */
  /** @type {CockpitRoutes['GET /api/inbox']} */
  // @ts-expect-error the inbox does not answer { stopped }
  const wrong = () => ({ status: 200, body: { stopped: 'none' } });
  /** @type {CockpitRoutes['POST /api/runs/:target/:issue/stop']} */
  const busy = () => ({ status: 409, body: { error: '#7 has no session running' } });
  assert.deepEqual(busy(/** @type {any} */ ({})), { status: 409, body: { error: '#7 has no session running' } });
  assert.equal(typeof wrong, 'function');
});

test('stop the factory logs it, then takes the step the factory gives: finish first, then kill', async () => {
  /** @type {string[]} */
  const lines = [];
  const steps = ['finish', 'kill'];
  const stopFactory = () => { lines.push('(stop)'); return steps.shift(); };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: {}, gh: {}, board: {}, log: (m) => lines.push(m), ws: {}, stopFactory }));
  const stop = routes['POST /api/factory/stop'];
  const req = { params: {}, body: {}, query: new URLSearchParams() };
  assert.deepEqual(await stop(req), { status: 200, body: { step: 'finish' } });
  assert.deepEqual(await stop(req), { status: 200, body: { step: 'kill' } });
  assert.deepEqual(lines, ['cockpit: stop the factory', '(stop)', 'cockpit: stop the factory', '(stop)']);
});

test('lines about the factory go to factoryLog, lines about an issue to log', async () => {
  const lines = [], factory = [];
  const dir = tempDir('cockpit-factory-log-');
  const layers = { default: {}, config: {}, local: {}, target: {}, page: {} };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: { ...config, maxParallelChecks: 1, pollSec: 60 }, gh: {}, board: { stop: () => true }, log: (m) => lines.push(m),
    factoryLog: (m) => factory.push(m), ws: {}, stopFactory: () => 'finish', settings: { dir, file: { pollSec: 60 }, layers } }));
  const req = { params: { issue: 7 }, body: {}, query: new URLSearchParams() };
  await routes['POST /api/runs/:issue/stop'](req);
  await routes['POST /api/factory/stop'](req);
  await routes['PATCH /api/settings']({ ...req, body: { pollSec: 90 } });
  assert.deepEqual(lines, ['#7 cockpit: stopped']);
  assert.deepEqual(factory, ['cockpit: stop the factory', 'cockpit: set pollSec to 90']);
});

test('stop the factory without a stopFactory is not found and logs nothing', async () => {
  /** @type {string[]} */
  const lines = [];
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: {}, gh: {}, board: {}, log: (m) => lines.push(m), ws: {} }));
  const req = { params: {}, body: {}, query: new URLSearchParams() };
  assert.deepEqual(await routes['POST /api/factory/stop'](req), { status: 404, body: { error: 'not found' } });
  assert.deepEqual(lines, []);
});

/** The inbox route with fake `gh` lists, a clock the test moves, and how often each list was read. */
function inboxSetup({ fail = null } = {}) {
  const calls = { candidates: 0, open: 0 };
  let time = 1_000_000;
  const cfg = { ...config, repo: 'me/web', runDir: inRoot('runs', 'web') };
  const candidates = [{ number: 7, kind: 'issue', title: 'Item 7', body: 'Body 7', labels: [cfg.states.needsHuman], headRef: null, assignees: [cfg.owner],
    comments: [{ author: cfg.owner, body: stopped('implement', 'It broke.', cfg.states.needsHuman), at: '2026-11-01T01:00:00Z' }] }];
  const openIssues = [{ number: 9, title: 'Issue 9', url: 'https://github.com/me/web/issues/9', body: 'Do it.', labels: [], blockedBy: [],
    subIssues: { total: 0, completed: 0 }, pullRequests: [], priority: null, effort: null, assignees: [cfg.owner] }];
  const gh = {
    listCandidates: async () => { calls.candidates++; if (fail) throw new Error(fail); return candidates; },
    listOpenIssues: async () => { calls.open++; return openIssues; },
  };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: () => {}, ws: {}, now: () => time }));
  const get = () => routes['GET /api/inbox']({ params: {}, body: {}, query: new URLSearchParams() });
  return { calls, get, later: (ms) => { time += ms; } };
}

test('the inbox route answers the stopped items and the ready issues', async () => {
  const { get } = inboxSetup();
  const r = /** @type {any} */ (await get());
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stopped.map((s) => [s.number, s.stage]), [[7, 'implement']]);
  assert.deepEqual(r.body.ready.map((i) => i.number), [9]);
  assert.deepEqual(r.body.setup, []);
});

test('a second inbox call within 15 s does not call gh again; one after does', async () => {
  const { calls, get, later } = inboxSetup();
  await get();
  later(14_000);
  const again = await get();
  assert.equal(again.status, 200);
  assert.deepEqual(calls, { candidates: 1, open: 1 });
  later(2_000);
  await get();
  assert.deepEqual(calls, { candidates: 2, open: 2 });
});

test('a gh error answers 502 with its message cut to 300 characters, and is not cached', async () => {
  const { calls, get } = inboxSetup({ fail: `gh failed: ${'x'.repeat(400)}` });
  const r = /** @type {any} */ (await get());
  assert.equal(r.status, 502);
  assert.equal(r.body.error.length, 300);
  assert.match(r.body.error, /^could not read GitHub: gh failed: x+$/);
  await get();
  assert.equal(calls.candidates, 2);
});

test('a gh failure that is not an Error answers 502 with what it threw', async () => {
  const gh = { listCandidates: async () => { throw 'gh: no network'; }, listOpenIssues: async () => [] };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: config, gh, board: {}, log: () => {}, ws: {} }));
  const r = await routes['GET /api/inbox']({ params: {}, body: {}, query: new URLSearchParams() });
  assert.deepEqual(r, { status: 502, body: { error: 'could not read GitHub: gh: no network' } });
});

/** The retry and approve routes with a fake `gh` that keeps labels and comments and records each write in order. */
function actionSetup({ failRemove = null, labels = null, stop = stopped('implement', 'It broke.', config.states.needsHuman) } = {}) {
  const cfg = { ...config, repo: 'me/web', runDir: inRoot('runs', 'web') };
  /** @type {any[][]} */
  const calls = [];
  /** @type {string[]} */
  const lines = [];
  const candidate = { number: 7, kind: 'issue', title: 'Item 7', body: 'Body 7', labels: labels ?? [cfg.states.needsHuman], headRef: null, assignees: [cfg.owner],
    comments: [{ author: cfg.owner, body: stop, at: '2026-11-01T01:00:00Z' }] };
  const open = { number: 9, title: 'Issue 9', url: 'https://github.com/me/web/issues/9', body: 'Do it.', labels: [], blockedBy: [],
    subIssues: { total: 0, completed: 0 }, pullRequests: [], priority: null, effort: null };
  const find = (n) => [candidate, open].find((i) => i.number === n);
  const gh = {
    listCandidates: async () => [candidate].filter((c) => c.labels.length),
    listOpenIssues: async () => [open],
    comment: async (_c, n, body) => { calls.push(['comment', n, body]); candidate.comments.push({ author: cfg.owner, body, at: '2026-11-02T00:00:00Z' }); },
    addLabel: async (_c, n, label) => { calls.push(['addLabel', n, label]); find(n).labels.push(label); },
    removeLabel: async (_c, n, label) => {
      calls.push(['removeLabel', n, label]);
      if (failRemove) { const message = failRemove; failRemove = null; throw new Error(message); }
      const i = find(n); i.labels = i.labels.filter((l) => l !== label);
    },
  };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: (m) => lines.push(m), ws: {} }));
  const retry = (n, body = {}) => routes['POST /api/items/:n/retry']({ params: { n }, body, query: new URLSearchParams() });
  const approve = (n, body) => routes['POST /api/issues/:n/approve']({ params: { n }, body, query: new URLSearchParams() });
  return { cfg, calls, lines, retry, approve, candidate, open };
}

test('a retry with an answer posts it first, as it is, then removes needs-human, and logs it', async () => {
  const { cfg, calls, lines, retry } = actionSetup();
  const r = await retry(7, { answer: 'Use b.' });
  assert.deepEqual(r, { status: 200, body: { retried: 7 } });
  assert.deepEqual(calls, [['comment', 7, 'Use b.'], ['removeLabel', 7, cfg.states.needsHuman]]);
  assert.deepEqual(lines, ['#7 cockpit: retried, with an answer']);
});

test('a retry without an answer only removes needs-human, and logs it', async () => {
  const { cfg, calls, lines, retry } = actionSetup();
  assert.deepEqual(await retry(7), { status: 200, body: { retried: 7 } });
  assert.deepEqual(calls, [['removeLabel', 7, cfg.states.needsHuman]]);
  assert.deepEqual(lines, ['#7 cockpit: retried']);
});

test('an implement draft retry adds the implement trigger before it removes needs-human', async () => {
  const stop = stopped('implement', reasons.draft('https://github.com/me/web/pull/8', '- package.json'), config.states.needsHuman);
  const { cfg, calls, retry } = actionSetup({ stop });
  assert.equal((await retry(7, { answer: 'Go.' })).status, 200);
  assert.deepEqual(calls, [['comment', 7, 'Go.'], ['addLabel', 7, cfg.triggers.implement], ['removeLabel', 7, cfg.states.needsHuman]]);
});

test('a double retry: the second is 409 and only one comment is posted', async () => {
  const { calls, lines, retry } = actionSetup();
  await retry(7, { answer: 'Use b.' });
  const again = await retry(7, { answer: 'Use b.' });
  assert.deepEqual(again, { status: 409, body: { error: '#7 is not waiting for you' } });
  assert.equal(calls.filter((c) => c[0] === 'comment').length, 1);
  assert.equal(lines.length, 1);
});

test('a retry of an item without needs-human is 409 and changes nothing', async () => {
  const { calls, retry } = actionSetup({ labels: ['agent:review'] });
  assert.deepEqual(await retry(7), { status: 409, body: { error: '#7 is not waiting for you' } });
  assert.deepEqual(calls, []);
});

test('an answer of 20 001 characters is 400, and gh is not called', async () => {
  const { calls, retry } = actionSetup();
  const r = /** @type {any} */ (await retry(7, { answer: 'x'.repeat(20_001) }));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /20 000 characters/);
  assert.deepEqual(calls, []);
  assert.equal((await retry(7, { answer: 'x'.repeat(20_000) })).status, 200);
});

test('an answer that is not text is 400', async () => {
  const { retry } = actionSetup();
  assert.equal((await retry(7, { answer: 5 })).status, 400);
});

test('a failing removeLabel after the comment is 502 with "posted your answer"; a retry without an answer then only changes the labels', async () => {
  const { cfg, calls, lines, retry } = actionSetup({ failRemove: `gh: HTTP 500 ${'y'.repeat(400)}` });
  const r = /** @type {any} */ (await retry(7, { answer: 'Use b.' }));
  assert.equal(r.status, 502);
  assert.match(r.body.error, /^posted your answer, but could not remove agent:needs-human: gh: HTTP 500 y+$/);
  assert.equal(r.body.error.length, 300);
  assert.deepEqual(lines, []);
  assert.deepEqual(await retry(7), { status: 200, body: { retried: 7 } });
  assert.deepEqual(calls, [['comment', 7, 'Use b.'], ['removeLabel', 7, cfg.states.needsHuman], ['removeLabel', 7, cfg.states.needsHuman]]);
});

test('a failing gh before anything was done is 502 and says nothing was posted', async () => {
  const { retry } = actionSetup({ failRemove: 'gh: no network' });
  assert.deepEqual(await retry(7), { status: 502, body: { error: 'could not remove agent:needs-human: gh: no network' } });
});

test('approve for implement adds the implement trigger and logs it; a second approve is 409', async () => {
  const { cfg, calls, lines, approve } = actionSetup();
  assert.deepEqual(await approve(9, { stage: 'implement' }), { status: 200, body: { approved: 9, stage: 'implement' } });
  assert.deepEqual(calls, [['addLabel', 9, cfg.triggers.implement]]);
  assert.deepEqual(lines, ['#9 cockpit: approved for implement']);
  assert.deepEqual(await approve(9, { stage: 'implement' }), { status: 409, body: { error: `#9 has ${cfg.triggers.implement}` } });
  assert.equal(calls.length, 1);
});

test('approve for explore adds the explore trigger', async () => {
  const { cfg, calls, lines, approve } = actionSetup();
  assert.deepEqual(await approve(9, { stage: 'explore' }), { status: 200, body: { approved: 9, stage: 'explore' } });
  assert.deepEqual(calls, [['addLabel', 9, cfg.triggers.explore]]);
  assert.deepEqual(lines, ['#9 cockpit: approved for explore']);
});

test('approve for another stage is 400, and an issue that is not open is 409', async () => {
  const { calls, approve } = actionSetup();
  assert.equal((await approve(9, { stage: 'review' })).status, 400);
  assert.equal((await approve(9, {})).status, 400);
  assert.deepEqual(await approve(12, { stage: 'implement' }), { status: 409, body: { error: '#12 is not open' } });
  assert.deepEqual(calls, []);
});

test('a body that is not a JSON object is 400 on retry and on approve, and gh is not called', async () => {
  const { calls, retry, approve } = actionSetup();
  for (const body of [null, 5, 'text', [1]]) {
    assert.deepEqual(await retry(7, body), { status: 400, body: { error: 'send the body as a JSON object' } });
    assert.deepEqual(await approve(9, body), { status: 400, body: { error: 'send the body as a JSON object' } });
  }
  assert.deepEqual(calls, []);
});

const SHA = 'a'.repeat(40);

/** A stop before setup as the implement stage posts it: lib/verify.mjs's own park text for `head`. */
async function beforeSetup(cfg, head = SHA) {
  const ws = fakeWorkspace({ againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'package.json' }] }),
    headInfo: async () => ({ sha: head }) });
  const { park } = await verifyBranch(ws, cfg, '/w', { before: 'setup' });
  return stopped('implement', /** @type {string} */ (park), cfg.states.needsHuman);
}

/**
 * The setup routes with a fake `gh` and a fake workspace that records each protectedDiff call; an Error as `diff` is thrown.
 * @param {{ stop?: string | null, labels?: string[] | null, extra?: any[], diff?: string | null | Error, failRemove?: string | null,
 *   failList?: string | null, failComment?: string | null }} [opts]
 */
async function setupRoutes({ stop = null, labels = null, extra = [], diff = 'diff --git a/package.json b/package.json\n', failRemove = null,
  failList = null, failComment = null } = {}) {
  const cfg = { ...config, repo: 'me/web', runDir: inRoot('runs', 'web'), protectedFiles: ['package.json'], protectedDirs: ['scripts/'] };
  /** @type {any[][]} */
  const calls = [];
  /** @type {string[]} */
  const lines = [];
  const candidate = { number: 7, kind: 'issue', title: 'Item 7', body: 'Body 7', labels: labels ?? [cfg.states.needsHuman], headRef: null, assignees: [cfg.owner],
    comments: [{ author: cfg.owner, body: stop ?? await beforeSetup(cfg), at: '2026-11-01T01:00:00Z' }, ...extra] };
  const gh = {
    listCandidates: async () => { if (failList) throw new Error(failList); return [candidate].filter((c) => c.labels.length); },
    listOpenIssues: async () => [],
    comment: async (_c, n, body) => { calls.push(['comment', n, body]); if (failComment) throw new Error(failComment); candidate.comments.push({ author: cfg.owner, body, at: '2026-11-02T00:00:00Z' }); },
    removeLabel: async (_c, n, label) => {
      calls.push(['removeLabel', n, label]);
      if (failRemove) { const message = failRemove; failRemove = null; throw new Error(message); }
      candidate.labels = candidate.labels.filter((l) => l !== label);
    },
  };
  const ws = fakeWorkspace({ protectedDiff: async (dir, sha, paths) => { calls.push(['protectedDiff', dir, sha, paths]); if (diff instanceof Error) throw diff; return diff; } });
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: (m) => lines.push(m), ws }));
  const getDiff = (n) => routes['GET /api/items/:n/setup-diff']({ params: { n }, body: {}, query: new URLSearchParams() });
  const approve = (n, body) => routes['POST /api/items/:n/approve-setup']({ params: { n }, body, query: new URLSearchParams() });
  return { cfg, ws, calls, lines, getDiff, approve, candidate };
}

test('the setup diff of a setup item is the protected paths\' diff at the sha its stop names', async () => {
  const { cfg, ws, calls, getDiff } = await setupRoutes();
  const r = await getDiff(7);
  assert.deepEqual(r, { status: 200, body: { sha: SHA, files: ['protected file changed: package.json'], diff: 'diff --git a/package.json b/package.json\n' } });
  assert.deepEqual(calls, [['protectedDiff', ws.paths(7).worktree, SHA, [...BUILT_IN_FILES, ...cfg.protectedFiles, ...BUILT_IN_DIRS, ...cfg.protectedDirs]]]);
});

test('the setup diff of an item that waits for another reason, or of an unknown item, is 404', async () => {
  const { calls, getDiff } = await setupRoutes({ stop: stopped('implement', 'It broke.', config.states.needsHuman) });
  assert.deepEqual(await getDiff(7), { status: 404, body: { error: '#7 is not waiting for a setup approval' } });
  assert.deepEqual(await getDiff(12), { status: 404, body: { error: '#12 is not waiting for a setup approval' } });
  assert.deepEqual(calls, []);
});

test('the setup diff of a sha the factory\'s clone does not have is 404', async () => {
  const { getDiff } = await setupRoutes({ diff: null });
  assert.deepEqual(await getDiff(7), { status: 404, body: { error: `the factory's clone does not have ${SHA.slice(0, 7)}` } });
});

test('the setup diff whose worktree cannot be read is 404 with a plain sentence, and the cause goes to the terminal', async () => {
  const { getDiff, lines } = await setupRoutes({ diff: new Error("ENOENT: no such file or directory, open '/w/.git'") });
  assert.deepEqual(await getDiff(7), { status: 404, body: { error: "the factory's clone has no readable worktree for #7; see the terminal" } });
  assert.deepEqual(lines, ["#7 cockpit: could not read the setup diff: ENOENT: no such file or directory, open '/w/.git'"]);
});

test('approve setup with the stop\'s sha posts the approval line, removes needs-human, and logs it', async () => {
  const { cfg, calls, lines, approve } = await setupRoutes();
  assert.deepEqual(await approve(7, { sha: SHA }), { status: 200, body: { approvedSetup: 7, sha: SHA } });
  assert.deepEqual(calls, [['comment', 7, `approve protected setup ${SHA}`], ['removeLabel', 7, cfg.states.needsHuman]]);
  assert.deepEqual(lines, ['#7 cockpit: approved setup for aaaaaaa']);
});

test('approve setup with another sha is 409 and changes nothing', async () => {
  const { calls, lines, approve } = await setupRoutes();
  assert.deepEqual(await approve(7, { sha: 'b'.repeat(40) }), { status: 409, body: { error: 'the branch moved; read the new diff first' } });
  assert.deepEqual(calls, []);
  assert.deepEqual(lines, []);
});

test('approve setup that is already approved is 409, with no second comment', async () => {
  const { approve, calls } = await setupRoutes({ extra: [{ author: config.owner, body: `approve protected setup ${SHA}`, at: '2026-11-01T02:00:00Z' }] });
  assert.deepEqual(await approve(7, { sha: SHA }), { status: 409, body: { error: `setup for ${SHA.slice(0, 7)} is already approved; retry #7 to run it` } });
  assert.deepEqual(calls, []);
});

test('a double approve: the second is 409 and only one comment is posted', async () => {
  const { approve, calls } = await setupRoutes();
  assert.equal((await approve(7, { sha: SHA })).status, 200);
  assert.deepEqual(await approve(7, { sha: SHA }), { status: 409, body: { error: '#7 is not waiting for a setup approval' } });
  assert.equal(calls.filter((c) => c[0] === 'comment').length, 1);
});

test('approve setup without a sha, or with a body that is not an object, is 400', async () => {
  const { approve, calls } = await setupRoutes();
  for (const body of [{}, { sha: 5 }, null, [1]]) assert.equal((await approve(7, body)).status, 400);
  assert.deepEqual(calls, []);
});

test('approve setup whose label removal fails is 502 and says the approval was posted', async () => {
  const { approve, lines } = await setupRoutes({ failRemove: 'gh: no network' });
  assert.deepEqual(await approve(7, { sha: SHA }),
    { status: 502, body: { error: 'posted the approval, but could not remove agent:needs-human: gh: no network' } });
  assert.deepEqual(lines, []);
});

test('the setup diff and approve setup answer 502 when gh cannot list the items, and change nothing', async () => {
  const { approve, getDiff, calls, lines } = await setupRoutes({ failList: 'gh: no network' });
  assert.deepEqual(await getDiff(7), { status: 502, body: { error: 'could not read GitHub: gh: no network' } });
  assert.deepEqual(await approve(7, { sha: SHA }), { status: 502, body: { error: 'could not read GitHub: gh: no network' } });
  assert.deepEqual(calls, []);
  assert.deepEqual(lines, []);
});

test('approve setup whose comment fails is 502, says the approval was not posted, and keeps needs-human', async () => {
  const { approve, calls, lines } = await setupRoutes({ failComment: `gh: HTTP 500 ${'y'.repeat(400)}` });
  const r = /** @type {any} */ (await approve(7, { sha: SHA }));
  assert.equal(r.status, 502);
  assert.match(r.body.error, /^could not post the approval: gh: HTTP 500 y+$/);
  assert.equal(r.body.error.length, 300);
  assert.deepEqual(calls, [['comment', 7, `approve protected setup ${SHA}`]]);
  assert.deepEqual(lines, []);
});

test('the setup diff without protected paths in the config asks for the built-in ones only', async () => {
  const { cfg, ws, calls, getDiff } = await setupRoutes();
  delete (/** @type {any} */ (cfg)).protectedFiles;
  delete (/** @type {any} */ (cfg)).protectedDirs;
  assert.equal((await getDiff(7)).status, 200);
  assert.deepEqual(calls, [['protectedDiff', ws.paths(7).worktree, SHA, [...BUILT_IN_FILES, ...BUILT_IN_DIRS]]]);
});

test('failures that are not Errors are reported with what was thrown', async () => {
  const cfg = { ...config, repo: 'me/web', runDir: inRoot('runs', 'web'), protectedFiles: ['package.json'] };
  const candidate = { number: 7, kind: 'issue', title: 'Item 7', body: 'Body 7', labels: [cfg.states.needsHuman], headRef: null, assignees: [cfg.owner],
    comments: [{ author: cfg.owner, body: await beforeSetup(cfg), at: '2026-11-01T01:00:00Z' }] };
  /** @type {string[]} */
  const lines = [];
  let failComment = true;
  const gh = {
    listCandidates: async () => [candidate],
    comment: async () => { if (failComment) throw 'gh: no network'; },
    removeLabel: async () => { throw 'gh: rate limited'; },
  };
  const ws = fakeWorkspace({ protectedDiff: async () => { throw 'git: broken'; } });
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: (m) => lines.push(m), ws }));
  const at = (route, body = {}) => routes[route]({ params: { n: 7 }, body, query: new URLSearchParams() });
  assert.equal((await at('GET /api/items/:n/setup-diff')).status, 404);
  assert.deepEqual(lines, ['#7 cockpit: could not read the setup diff: git: broken']);
  assert.deepEqual(await at('POST /api/items/:n/approve-setup', { sha: SHA }),
    { status: 502, body: { error: 'could not post the approval: gh: no network' } });
  failComment = false;
  assert.deepEqual(await at('POST /api/items/:n/approve-setup', { sha: SHA }),
    { status: 502, body: { error: 'posted the approval, but could not remove agent:needs-human: gh: rate limited' } });
});

test('retry and approve answer 502 when gh cannot read the items, and change nothing', async () => {
  const fail = async () => { throw new Error('gh: no network'); };
  const gh = { listCandidates: fail, listOpenIssues: fail, comment: fail, addLabel: fail, removeLabel: fail };
  /** @type {string[]} */
  const lines = [];
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: config, gh, board: {}, log: (m) => lines.push(m), ws: {} }));
  const query = new URLSearchParams();
  assert.deepEqual(await routes['POST /api/items/:n/retry']({ params: { n: 7 }, body: {}, query }),
    { status: 502, body: { error: 'could not read GitHub: gh: no network' } });
  assert.deepEqual(await routes['POST /api/issues/:n/approve']({ params: { n: 9 }, body: { stage: 'implement' }, query }),
    { status: 502, body: { error: 'could not read GitHub: gh: no network' } });
  assert.deepEqual(lines, []);
});

/**
 * The history routes over a log folder with three runs: #7 implement (pull request #12) and review (pushed on #12),
 * #9 explore from older logs (stopped). A clock the test moves, and how often each gh list was read. `reads` has each
 * read of one item, like `comments 7`, in the order they were made. `gone` maps an item, or one read like `comments 7`, to the error it throws;
 * `repo` is read as `repo`, and fails with `fail` too. `merged` is when and by whom pull request #12 was merged;
 * `autoMerged` adds the factory's "Merged by auto-merge" comment on it.
 * @param {{ fail?: string | null, gone?: Map<number | string, string>, merged?: { mergedAt: string, mergedBy: string } | null, autoMerged?: boolean }} [opts]
 */
function historySetup({ fail = null, gone = new Map(), merged = null, autoMerged = false } = {}) {
  const runDir = tempDir('cockpit-history-');
  const cfg = { ...config, repo: 'me/web', runDir };
  const H = Date.parse('2026-11-01T10:00:00Z'), iso = (ms) => new Date(ms).toISOString(), min = (m) => H + m * 60_000;
  const result = (turns) => JSON.stringify({ type: 'result', num_turns: turns, total_cost_usd: 0.1 * turns, usage: { input_tokens: 10, output_tokens: 1 } });
  const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  const step = (step, at, extra = {}) => `${JSON.stringify({ step, start: iso(at), ms: 1000, ok: true, ...extra })}\n`;
  const logs7 = join(runDir, 'logs', 'issue-7'), logs9 = join(runDir, 'logs', 'issue-9');
  put(logPath(logs7, 1, 'gate', min(1)), `${JSON.stringify({ type: 'result', num_turns: 2, structured_output: { confidence: 82 } })}\n--- stderr ---\n`);
  put(logPath(logs7, 2, 'implement', min(2)), result(5));
  put(logPath(logs7, 1, 'rework', min(61)), result(3));
  put(join(logs7, 'steps.jsonl'), step('setup', min(0), { stage: 'implement' }) + step('checks', min(10)) + step('setup', min(60), { stage: 'review' }));
  put(logPath(logs9, 1, 'explore', min(30)), result(4));
  const pr = 'https://github.com/me/web/pull/12';
  const comments = [
    { author: cfg.owner, body: pullRequest(pr), at: iso(min(12)), on: 7 },
    { author: cfg.owner, body: stopped('implement', reasons.draft(pr, '- package.json'), cfg.states.needsHuman), at: iso(min(13)), on: 7 },
    { author: cfg.owner, body: 'please rename it', at: iso(min(40)), on: 12 },
    { author: cfg.owner, body: rework('Renamed.'), at: iso(min(65)), on: 12 },
    { author: cfg.owner, body: stopped('explore', reasons.noChanges(), cfg.states.needsHuman), at: iso(min(35)), on: 9 },
    ...(autoMerged ? [{ author: cfg.owner, body: mergedByAutoMerge('abcdef1234', iso(min(90))), at: iso(min(90)), on: 12 }] : []),
  ];
  const events = [
    { issue: 7, event: 'labeled', at: iso(min(13)) }, { issue: 7, event: 'unlabeled', at: iso(min(50)) },
    { issue: 12, event: 'labeled', at: iso(min(66)) }, { issue: 9, event: 'labeled', at: iso(min(35)) },
  ];
  const calls = { comments: 0, events: 0 };
  const titleReads = { count: 0 };
  /** @type {string[]} */
  const reads = [];
  const titles = new Map([[7, 'Add a'], [8, 'No runs']]);
  const read = (what, n) => {
    reads.push(`${what} ${n}`);
    if (fail) throw new Error(fail);
    const error = gone.get(n) ?? gone.get(`${what} ${n}`);
    if (error) throw new Error(error);
  };
  let time = 1_000_000;
  const gh = {
    listAllIssueComments: async () => { calls.comments++; if (fail) throw new Error(fail); return comments; },
    listLabelEvents: async () => { calls.events++; return events; },
    listIssueTitles: async () => { titleReads.count++; return [...titles].map(([number, title]) => ({ number, title })); },
    listIssueComments: async (_, n) => { read('comments', n); return comments.filter((c) => c.on === n); },
    listIssueLabelEvents: async (_, n) => { read('events', n); return events.filter((e) => e.issue === n); },
    issueTitle: async (_, n) => { read('title', n); return titles.get(n) ?? null; },
    pullRequestMerge: async (_, n) => { read('merge', n); return n === 12 && merged ? merged : { mergedAt: null, mergedBy: null }; },
    repoName: async () => { reads.push('repo'); if (fail) throw new Error(fail); return cfg.repo; },
  };
  /** @type {string[]} */
  const logReads = [];
  const readLogFile = (file) => { logReads.push(file); return readLog(file); };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: () => {}, ws: {}, now: () => time, readLogFile }));
  const list = async (q = '') => /** @type {any} */ (await routes['GET /api/history']({ params: {}, body: {}, query: new URLSearchParams(q) }));
  const one = async (n, q = '') => /** @type {any} */ (await routes['GET /api/history/:issue']({ params: { issue: n }, body: {}, query: new URLSearchParams(q) }));
  return { list, one, calls, titleReads, reads, logReads, min, pr, later: (ms) => { time += ms; } };
}

test('two history list requests of the same unchanged logs read each log file once', async () => {
  const { list, logReads } = historySetup();
  const first = (await list()).body.runs;
  const read = logReads.length;
  assert.ok(read > 0);
  assert.deepEqual(new Set(logReads).size, read);
  assert.deepEqual((await list()).body.runs, first);
  assert.equal(logReads.length, read);
});

test("the history routes give each run its issue's title, null for an issue gh does not list", async () => {
  const { list, one } = historySetup();
  assert.deepEqual((await list()).body.runs.map((x) => [x.issue, x.title]), [[7, 'Add a'], [9, null], [7, 'Add a']]);
  assert.equal((await one(7)).body.title, 'Add a');
  assert.equal((await one(9)).body.title, null);
});

test('the history list shares one read of the issue titles for 60 s', async () => {
  const { list, one, titleReads, later } = historySetup();
  await list();
  await one(7);
  later(59_000);
  await list();
  assert.equal(titleReads.count, 1);
  later(2_000);
  await list();
  assert.equal(titleReads.count, 2);
});

test('the history route lists every run, newest first, with its stage and outcome, from one read of the comments', async () => {
  const { list, calls, pr } = historySetup();
  const r = await list();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.runs.map((x) => [x.issue, x.index, x.stage, x.outcome, x.sessionCount, x.stepCount]), [
    [7, 2, 'review', { kind: 'pushed' }, 1, 1],
    [9, 1, 'explore', { kind: 'stopped', label: 'no changes', stage: 'explore', questions: [] }, 1, 0],
    [7, 1, 'implement', { kind: 'pull request', url: pr }, 2, 2],
  ]);
  assert.equal(r.body.runs[2].usage.turns, 7);
  assert.ok(r.body.runs.every((x) => !('sessions' in x) && !('steps' in x)));
  assert.deepEqual(calls, { comments: 1, events: 0 });
});

test('the history route filters by stage and by outcome, and refuses a value that is not one', async () => {
  const { list } = historySetup();
  const keys = (r) => r.body.runs.map((x) => [x.issue, x.index]);
  assert.deepEqual(keys(await list('stage=review')), [[7, 2]]);
  assert.deepEqual(keys(await list('outcome=stopped')), [[9, 1]]);
  assert.deepEqual(keys(await list('stage=implement&outcome=pull+request')), [[7, 1]]);
  assert.deepEqual(keys(await list('stage=merge')), []);
  assert.deepEqual(await list('stage=deploy'), { status: 400, body: { error: 'the stage must be implement, explore, review or merge' } });
  assert.deepEqual(await list('outcome=merged'), { status: 400, body: { error: 'the outcome must be pull request, stopped, write-up, pushed, usage limit or unknown' } });
});

test('the history routes share one read of each gh list for 60 s', async () => {
  const { list, one, calls, reads, later } = historySetup();
  await list();
  await one(7);
  later(59_000);
  await list();
  await one(7);
  assert.deepEqual(calls, { comments: 1, events: 0 });
  assert.equal(reads.filter((r) => r === 'comments 7').length, 1);
  later(2_000);
  await list();
  await one(7);
  assert.deepEqual(calls, { comments: 2, events: 0 });
  assert.equal(reads.filter((r) => r === 'comments 7').length, 2);
});

test("one issue's history has its runs in full, with outcome, waits and its pull request", async () => {
  const { one, min, pr } = historySetup();
  const r = await one(7);
  assert.equal(r.status, 200);
  assert.equal(r.body.issue, 7);
  assert.deepEqual(r.body.pullRequest, { number: 12, url: pr, mergedAt: null, mergedBy: null, autoMerged: false });
  const [first, second] = r.body.runs;
  assert.deepEqual(first.sessions.map((s) => [s.name, s.seq, s.confidence]), [['gate', 1, 82], ['implement', 2, null]]);
  assert.deepEqual(first.steps.map((s) => s.step), ['setup', 'checks']);
  assert.deepEqual([first.stage, first.outcome, first.waits], ['implement', { kind: 'pull request', url: pr }, [{ from: min(13), to: min(50) }]]);
  assert.deepEqual([second.stage, second.outcome, second.waits], ['review', { kind: 'pushed' }, [{ from: min(66), to: null }]]);
});

test("one issue's history gives each run the text of the comment that told its outcome, and each session's output", async () => {
  const { one, list } = historySetup();
  const runs = (await one(7)).body.runs;
  assert.deepEqual(runs.map((x) => x.text), [pullRequest('https://github.com/me/web/pull/12'), rework('Renamed.')]);
  assert.deepEqual(runs[0].sessions.map((s) => s.output), [{ confidence: 82 }, null]);
  assert.equal((await one(9)).body.runs[0].text, stopped('explore', reasons.noChanges(), config.states.needsHuman));
  assert.ok((await list()).body.runs.every((x) => !('text' in x)));
});

test("one issue's history gives a stopped run its reason's first paragraph and the whole reason; other runs none", async () => {
  const { one } = historySetup();
  const [run] = (await one(9)).body.runs;
  assert.equal(run.detail, 'The agent produced no changes.');
  assert.equal(run.more, `The agent produced no changes.\n\nRemove the \`${config.states.needsHuman}\` label to try again.`);
  assert.deepEqual((await one(7)).body.runs.map((x) => [x.detail, x.more]), [[null, null], [null, null]]);
});

test("one issue's history reads only that issue and its pull request from GitHub, none of the repo-wide lists", async () => {
  const { one, calls, titleReads, reads } = historySetup();
  assert.equal((await one(7)).status, 200);
  assert.deepEqual([calls.comments, calls.events, titleReads.count], [0, 0, 0]);
  assert.deepEqual([...reads].sort(), ['comments 12', 'comments 7', 'events 12', 'events 7', 'merge 12', 'title 7']);
});

test("one issue's history says when and by whom its pull request was merged by hand", async () => {
  const { one, pr } = historySetup({ merged: { mergedAt: '2026-11-01T12:00:00Z', mergedBy: 'dennis' } });
  assert.deepEqual((await one(7)).body.pullRequest,
    { number: 12, url: pr, mergedAt: '2026-11-01T12:00:00Z', mergedBy: 'dennis', autoMerged: false });
});

test("one issue's history says its pull request was merged by auto-merge only with the factory's comment on it", async () => {
  const { one, pr } = historySetup({ merged: { mergedAt: '2026-11-01T11:30:00Z', mergedBy: 'dennis' }, autoMerged: true });
  assert.deepEqual((await one(7)).body.pullRequest,
    { number: 12, url: pr, mergedAt: '2026-11-01T11:30:00Z', mergedBy: 'dennis', autoMerged: true });
});

test("one issue's history without a pull request reads only the issue", async () => {
  const { one, reads } = historySetup();
  const r = await one(9);
  assert.equal(r.status, 200);
  assert.equal(r.body.pullRequest, null);
  assert.deepEqual([...reads].sort(), ['comments 9', 'events 9', 'title 9']);
  assert.deepEqual(r.body.runs[0].waits.map((w) => w.to), [null]);
});

test("one issue's history keeps its reads for 60 s, apart from another issue's", async () => {
  const { one, reads, later } = historySetup();
  await one(7);
  later(59_000);
  await one(7);
  await one(9);
  assert.equal(reads.filter((r) => r === 'comments 7').length, 1);
  assert.equal(reads.filter((r) => r === 'comments 9').length, 1);
  later(2_000);
  await one(7);
  assert.equal(reads.filter((r) => r === 'comments 7').length, 2);
});

test('an issue with no logs is a 404', async () => {
  const { one, calls, reads } = historySetup();
  assert.deepEqual(await one(8), { status: 404, body: { error: '#8 has no run logs' } });
  assert.deepEqual(calls, { comments: 0, events: 0 });
  assert.deepEqual(reads, []);
});

test('within the 60 s, ?fresh=1 on the history list reads its gh lists again', async () => {
  const { list, calls, titleReads, later } = historySetup();
  await list();
  later(10_000);
  assert.equal((await list('fresh=1')).status, 200);
  assert.deepEqual([calls.comments, titleReads.count], [2, 2]);
  await list();
  assert.deepEqual([calls.comments, titleReads.count], [2, 2]);
});

test("within the 60 s, ?fresh=1 on one issue's history reads its gh lists again", async () => {
  const { one, reads, later } = historySetup();
  await one(7);
  later(10_000);
  assert.equal((await one(7, 'fresh=1')).status, 200);
  assert.deepEqual([...reads].sort(), ['comments 12', 'comments 12', 'comments 7', 'comments 7', 'events 12', 'events 12', 'events 7', 'events 7', 'merge 12', 'merge 12', 'title 7', 'title 7']);
});

test('another value of fresh on the history routes is 400 and calls no gh', async () => {
  const { list, one, calls, titleReads, reads } = historySetup();
  for (const fresh of ['0', 'true', 'yes', '']) {
    assert.deepEqual(await list(`fresh=${fresh}`), { status: 400, body: { error: 'fresh must be 1' } }, fresh);
    assert.deepEqual(await one(7, `fresh=${fresh}`), { status: 400, body: { error: 'fresh must be 1' } }, fresh);
  }
  assert.deepEqual([calls.comments, calls.events, titleReads.count], [0, 0, 0]);
  assert.deepEqual(reads, []);
});

test('the history routes answer 502 when gh fails, cut to 300 characters, and do not keep the failure', async () => {
  const { list, one, calls, reads } = historySetup({ fail: `gh failed: ${'x'.repeat(400)}` });
  const r = await list();
  assert.equal(r.status, 502);
  assert.equal(r.body.error.length, 300);
  assert.equal(calls.comments, 1);
  const first = await one(7);
  assert.equal(first.status, 502);
  assert.equal(first.body.error.length, 300);
  const before = reads.filter((x) => x === 'comments 7').length;
  assert.equal((await one(7)).status, 502);
  assert.equal(reads.filter((x) => x === 'comments 7').length, before + 1);
});

test("one issue's history answers 200 with no title and outcome unknown when GitHub no longer has the issue", async () => {
  for (const error of ['gh api repos/me/web/issues/9 failed: gh: Not Found (HTTP 404)', 'gh api repos/me/web/issues/9 failed: gh: This issue was deleted (HTTP 410)']) {
    const { one } = historySetup({ gone: new Map([[9, error]]) });
    const r = await one(9);
    assert.equal(r.status, 200, error);
    assert.equal(r.body.title, null);
    assert.equal(r.body.pullRequest, null);
    assert.deepEqual(r.body.runs.map((x) => [x.outcome, x.waits]), [[{ kind: 'unknown' }, []]]);
  }
});

test("one issue's history still answers 502 when a read of the issue fails another way, or its pull request is not found", async () => {
  const other = historySetup({ gone: new Map([[9, 'gh api repos/me/web/issues/9 failed: gh: Server Error (HTTP 500)']]) });
  assert.equal((await other.one(9)).status, 502);
  const pr = historySetup({ gone: new Map([[12, 'gh api repos/me/web/issues/12 failed: gh: Not Found (HTTP 404)']]) });
  assert.equal((await pr.one(7)).status, 502);
});

test("one issue's history answers 502 when every read is a 404 because GitHub has no such repo, or the token cannot see it", async () => {
  const { one, reads } = historySetup({ fail: 'gh api repos/me/web/issues/9 failed: gh: Not Found (HTTP 404)' });
  const r = await one(9);
  assert.equal(r.status, 502);
  assert.match(r.body.error, /HTTP 404/);
  assert.ok(reads.includes('repo'));
});

test("one issue's history is 502 when only its comments or events are not found: the issue's title decides it is gone", async () => {
  for (const what of ['comments 9', 'events 9']) {
    const { one } = historySetup({ gone: new Map([[what, 'gh api repos/me/web/issues/9/x failed: gh: Not Found (HTTP 404)']]) });
    assert.equal((await one(9)).status, 502, what);
  }
});

/**
 * The stats route over a log folder with one issue's run, and fake gh lists that count their calls. The clock is
 * Wednesday 4 November 2026, noon, local time.
 */
function statsSetup({ fail = null, moreEvents = [] } = {}) {
  const runDir = tempDir('cockpit-stats-');
  const cfg = { ...config, repo: 'me/web', runDir };
  const at = (d, h = 0, m = 0) => new Date(2026, 10, d, h, m).getTime(), iso = (ms) => new Date(ms).toISOString();
  const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  const logs7 = join(runDir, 'logs', 'issue-7');
  put(logPath(logs7, 1, 'implement', at(3, 10, 1)), JSON.stringify({ type: 'result', num_turns: 3, total_cost_usd: 0.5, duration_ms: 60_000 }));
  put(join(logs7, 'steps.jsonl'), `${JSON.stringify({ step: 'setup', start: iso(at(3, 10)), ms: 1000, ok: true, stage: 'implement' })}\n`);
  const prs = [{ number: 12, ref: 'factory/issue-7', repo: 'me/web', state: 'open', merged: false, at: iso(at(3, 10, 30)), mergedAt: null, title: 't', body: '', draft: false, author: config.owner }];
  const comments = [{ author: cfg.owner, body: stopped('implement', reasons.noChanges(), cfg.states.needsHuman), at: iso(at(3, 10, 40)), on: 7 }];
  const events = [{ issue: 7, event: 'labeled', at: iso(at(4, 10)) }, ...moreEvents];
  const calls = { prs: 0, comments: 0, events: 0 };
  let time = at(4, 12);
  const gh = {
    listAllPullRequests: async () => { calls.prs++; if (fail) throw new Error(fail); return prs; },
    listAllIssueComments: async () => { calls.comments++; return comments; },
    listLabelEvents: async () => { calls.events++; return events; },
  };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: () => {}, ws: {}, now: () => time }));
  const stats = async (q = '') => /** @type {any} */ (await routes['GET /api/stats']({ params: {}, body: {}, query: new URLSearchParams(q) }));
  return { stats, calls, later: (ms) => { time += ms; } };
}

test('the stats route answers the stats of the last 30 days, today included, from the gh lists and the run logs', async () => {
  const { stats, calls } = statsSetup();
  const r = await stats();
  assert.equal(r.status, 200);
  assert.equal(r.body.days, 30);
  assert.deepEqual(r.body.totals, { pullRequests: 1, merged: 0, stops: 1, costUsd: 0.5, medianToPrMs: 30 * 60_000 });
  assert.equal(r.body.costByDay.length, 30);
  assert.deepEqual(r.body.costByDay.slice(-2), [{ day: '2026-11-03', costUsd: 0.5 }, { day: '2026-11-04', costUsd: 0 }]);
  assert.deepEqual(r.body.stopsByCause, [{ label: 'no changes', count: 1 }]);
  assert.deepEqual(r.body.rework, { issues: 1, reworked: 0 });
  assert.deepEqual(r.body.timeByWeek.at(-1), { week: '2026-W45', machineMs: 120_000, waitingMs: 2 * 3_600_000, waitingItems: 1 });
  assert.deepEqual(calls, { prs: 1, comments: 1, events: 1 });
});

test('the stats route counts each waiting item once, and a closed item with the label on waits only until it closed', async () => {
  const iso = (h) => new Date(2026, 10, 3, h).toISOString();
  const { stats } = statsSetup({ moreEvents: [
    { issue: 12, event: 'labeled', at: iso(8) }, { issue: 12, event: 'closed', at: iso(9) },
    { issue: 12, event: 'reopened', at: iso(20) }, { issue: 12, event: 'closed', at: iso(21) },
    { issue: 30, event: 'closed', at: iso(8) },
  ] });
  const week = (await stats()).body.timeByWeek.at(-1);
  assert.deepEqual([week.waitingMs, week.waitingItems], [2 * 3_600_000 + 2 * 3_600_000, 2]);
});

test('the stats route takes days from 1 to 365, and refuses any other value before calling gh', async () => {
  const { stats, calls } = statsSetup();
  assert.deepEqual((await stats('days=1')).body.costByDay.map((d) => d.day), ['2026-11-04']);
  assert.equal((await stats('days=365')).body.costByDay.length, 365);
  const before = { ...calls };
  for (const days of ['0', 'abc', '366', '1.5', '-3', '']) {
    assert.deepEqual(await stats(`days=${days}`), { status: 400, body: { error: 'days must be a whole number from 1 to 365' } }, days);
  }
  assert.deepEqual(calls, before);
});

test('the stats route shares one read of GitHub per days for 5 minutes', async () => {
  const { stats, calls, later } = statsSetup();
  await stats();
  await stats('days=30');
  assert.deepEqual(calls, { prs: 1, comments: 1, events: 1 });
  await stats('days=7');
  assert.deepEqual(calls, { prs: 2, comments: 2, events: 2 });
  later(299_000);
  await stats();
  assert.equal(calls.prs, 2);
  later(2_000);
  await stats();
  assert.equal(calls.prs, 3);
});

test('within the 5 minutes, ?fresh=1 on the stats reads GitHub again', async () => {
  const { stats, calls, later } = statsSetup();
  await stats();
  later(60_000);
  assert.equal((await stats('fresh=1')).status, 200);
  assert.deepEqual(calls, { prs: 2, comments: 2, events: 2 });
  await stats();
  assert.deepEqual(calls, { prs: 2, comments: 2, events: 2 });
});

test('another value of fresh on the stats is 400 and calls no gh', async () => {
  const { stats, calls } = statsSetup();
  for (const fresh of ['0', 'true', 'yes', '']) {
    assert.deepEqual(await stats(`fresh=${fresh}`), { status: 400, body: { error: 'fresh must be 1' } }, fresh);
  }
  assert.deepEqual(calls, { prs: 0, comments: 0, events: 0 });
});

test('the stats route answers 502 when gh fails, cut to 300 characters, and does not keep the failure', async () => {
  const { stats, calls } = statsSetup({ fail: `gh failed: ${'x'.repeat(400)}` });
  const r = await stats();
  assert.equal(r.status, 502);
  assert.equal(r.body.error.length, 300);
  await stats();
  assert.equal(calls.prs, 2);
});

test('the stats route answers with no run logs yet: no cost and no machine time', async () => {
  const cfg = { ...config, repo: 'me/web', runDir: tempDir('cockpit-stats-empty-') };
  const gh = { listAllPullRequests: async () => [], listAllIssueComments: async () => [], listLabelEvents: async () => [] };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: () => {}, ws: {}, now: () => new Date(2026, 10, 4, 12).getTime() }));
  const r = /** @type {any} */ (await routes['GET /api/stats']({ params: {}, body: {}, query: new URLSearchParams('days=7') }));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.totals.costUsd, r.body.timeByWeek.map((w) => w.machineMs)], [0, [0, 0]]);
});

/**
 * The settings routes over a real factory folder: a target with a secret in env, local.mjs with a local block and,
 * when given, a local.web.json. `writeFile` replaces the file write, to make it fail.
 */
async function settingsSetup({ page = null, writeFile = undefined, target = {}, local = false } = {}) {
  const dir = tempDir('cockpit-settings-');
  mkdirSync(join(dir, 'targets'));
  writeFileSync(join(dir, 'targets', 'web.mjs'), `export default ${JSON.stringify({ repo: 'me/web', baseBranch: 'main', pollSec: 120, env: { GH_TOKEN: 'secret-1', PORT: '{port}' }, ...target })};\n`);
  writeFileSync(join(dir, 'local.mjs'), "export default { owner: 'alex', local: { baseUrl: 'http://127.0.0.1:1', model: 'm', env: { KEY: 'secret-2' } } };\n");
  if (page) writeFileSync(join(dir, 'local.web.json'), JSON.stringify(page));
  const { cfg, file, layers } = await readSettings('web', { factoryRoot: dir, local });
  /** @type {string[]} */
  const lines = [];
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh: {}, board: {}, log: (m) => lines.push(m), ws: {}, settings: { dir, file, layers }, writeFile }));
  const call = async (key, { params = {}, body = {} } = {}) => /** @type {any} */ (await routes[key]({ params, body, query: new URLSearchParams() }));
  const saved = () => (existsSync(join(dir, 'local.web.json')) ? readFileSync(join(dir, 'local.web.json'), 'utf8') : null);
  return { cfg, dir, lines, saved, get: () => call('GET /api/settings'), patch: (body) => call('PATCH /api/settings', { body }),
    reset: (key) => call('DELETE /api/settings/:key', { params: { key } }) };
}
const entry = (r, key) => r.body.settings.find((s) => s.key === key);

test('the settings route lists every setting with its value, source, whether the page may change it, when a change applies and the file value', async () => {
  const { get } = await settingsSetup({ page: { maxParallel: 4 } });
  const r = await get();
  assert.equal(r.status, 200);
  assert.deepEqual(entry(r, 'pollSec'), { key: 'pollSec', value: 120, source: 'target', editable: true, applies: 'now', fileValue: 120 });
  assert.deepEqual(entry(r, 'maxParallel'), { key: 'maxParallel', value: 4, source: 'page', editable: true, applies: 'now', fileValue: 2 });
  assert.deepEqual(entry(r, 'maxParallelChecks'), { key: 'maxParallelChecks', value: 1, source: 'default', editable: true, applies: 'restart', fileValue: 1 });
  assert.deepEqual(entry(r, 'model').applies, 'next session');
  assert.deepEqual(entry(r, 'maxBudgetUsd').applies, 'next session');
  assert.deepEqual(entry(r, 'owner'), { key: 'owner', value: 'alex', source: 'local', editable: false, applies: 'restart' });
  assert.deepEqual(entry(r, 'setup'), { key: 'setup', value: [], source: 'config', editable: false, applies: 'restart', perTarget: true });
  assert.deepEqual(r.body.restartNeeded, []);
});

test("a key set in the target's part of local.mjs shows local.mjs as its source, and a page change goes over it", async () => {
  const dir = tempDir('cockpit-settings-part-');
  mkdirSync(join(dir, 'targets'));
  writeFileSync(join(dir, 'targets', 'web.mjs'), "export default { repo: 'me/web', baseBranch: 'main', model: 'haiku', confidenceThreshold: 70 };\n");
  writeFileSync(join(dir, 'local.mjs'), "export default { owner: 'alex', targets: { web: { model: 'sonnet', confidenceThreshold: 80 } } };\n");
  writeFileSync(join(dir, 'local.web.json'), JSON.stringify({ confidenceThreshold: 90 }));
  const { cfg, file, layers } = await readSettings('web', { factoryRoot: dir });
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh: {}, board: {}, log: () => {}, ws: {}, settings: { dir, file, layers } }));
  const r = /** @type {any} */ (await routes['GET /api/settings']({ params: {}, body: {}, query: new URLSearchParams() }));
  assert.deepEqual(entry(r, 'model'), { key: 'model', value: 'sonnet', source: 'local', editable: true, applies: 'next session', fileValue: 'sonnet' });
  assert.deepEqual(entry(r, 'confidenceThreshold'), { key: 'confidenceThreshold', value: 90, source: 'page', editable: true, applies: 'next session', fileValue: 80 });
  assert.equal(entry(r, 'targets'), undefined);
});

test("the settings route marks a target's own settings the page only shows, and no factory-wide or changeable one", async () => {
  const { get } = await settingsSetup();
  const r = await get();
  const perTarget = r.body.settings.filter((s) => s.perTarget).map((s) => s.key);
  for (const key of ['setup', 'env', 'target', 'repo', 'baseBranch']) assert.ok(perTarget.includes(key), key);
  for (const key of ['owner', 'bot', 'webPort', 'webHost', 'pollSec', 'model']) assert.equal(entry(r, key).perTarget, undefined, key);
  assert.deepEqual(r.body.settings.filter((s) => s.perTarget && s.editable), []);
});

test('with --local the models the local block sets are factory-wide, not a target\'s', async () => {
  const { get } = await settingsSetup({ local: true });
  const r = await get();
  assert.equal(entry(r, 'model').editable, false);
  assert.equal(entry(r, 'model').perTarget, undefined);
});

test('the settings route hides the values of env and leaves out the local block', async () => {
  const { get } = await settingsSetup();
  const r = await get();
  assert.deepEqual(entry(r, 'env').value, { GH_TOKEN: '…', PORT: '…' });
  assert.equal(entry(r, 'local'), undefined);
  assert.doesNotMatch(JSON.stringify(r.body), /secret-/);
});

test('the settings route leaves out functions', async () => {
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: { ...config, hook: () => {} }, gh: {}, board: {}, log: () => {}, ws: {},
    settings: { dir: tempDir('cockpit-settings-fn-'), file: config, layers: { default: {}, config, local: {}, target: {}, page: {} } } }));
  const r = /** @type {any} */ (await routes['GET /api/settings']({ params: {}, body: {}, query: new URLSearchParams() }));
  assert.equal(entry(r, 'hook'), undefined);
  assert.equal(entry(r, 'pollSec').value, config.pollSec);
});

test('a change of a setting that applies before a restart goes on the running settings and into local.web.json, and is logged', async () => {
  const { cfg, patch, saved, lines } = await settingsSetup({ page: { maxParallel: 4 } });
  const r = await patch({ pollSec: 60, turns: { implement: 90 } });
  assert.equal(r.status, 200);
  assert.deepEqual([cfg.pollSec, cfg.turns, cfg.maxParallel], [60, { implement: 90 }, 4]);
  assert.deepEqual(JSON.parse(saved()), { maxParallel: 4, pollSec: 60, turns: { implement: 90 } });
  assert.deepEqual(entry(r, 'pollSec'), { key: 'pollSec', value: 60, source: 'page', editable: true, applies: 'now', fileValue: 120 });
  assert.deepEqual(r.body.restartNeeded, []);
  assert.deepEqual(lines, ['cockpit: set pollSec to 60', 'cockpit: set turns to {"implement":90}']);
});

test('a change of maxParallelChecks is saved but waits for a restart', async () => {
  const { cfg, patch, saved, get } = await settingsSetup();
  const r = await patch({ maxParallelChecks: 3 });
  assert.equal(r.status, 200);
  assert.equal(cfg.maxParallelChecks, 1);
  assert.deepEqual(JSON.parse(saved()), { maxParallelChecks: 3 });
  assert.deepEqual(r.body.restartNeeded, ['maxParallelChecks']);
  assert.deepEqual(entry(r, 'maxParallelChecks'), { key: 'maxParallelChecks', value: 3, source: 'page', editable: true, applies: 'restart', fileValue: 1 });
  assert.deepEqual((await get()).body.restartNeeded, ['maxParallelChecks']);
});

test('a setting that decides what runs, what the sandbox reaches or what merges is 400, and nothing is saved', async () => {
  for (const key of ['setup', 'autoMerge', 'webHost', 'owner', 'env', 'local', 'nonsense']) {
    const { cfg, patch, saved, lines } = await settingsSetup({ page: { maxParallel: 4 } });
    const before = saved();
    const r = await patch({ pollSec: 60, [key]: 'x' });
    assert.deepEqual(r, { status: 400, body: { error: `${key} can only be changed in the file` } }, key);
    assert.equal(saved(), before, key);
    assert.equal(cfg.pollSec, 120, key);
    assert.deepEqual(lines, [], key);
  }
});

test('with --local a change of the model or budget is 400, as the local block sets them, and nothing is saved', async () => {
  for (const key of ['model', 'gateModel', 'simpleModel', 'maxBudgetUsd']) {
    const { cfg, patch, saved, lines } = await settingsSetup({ page: { maxParallel: 4 }, local: true });
    const before = saved();
    const r = await patch({ pollSec: 60, [key]: key === 'maxBudgetUsd' ? 5 : 'opus' });
    assert.deepEqual(r, { status: 400, body: { error: `${key} is set by the local block in local.mjs while the factory runs with --local` } }, key);
    assert.equal(saved(), before, key);
    assert.deepEqual([cfg.pollSec, cfg.model, cfg.maxBudgetUsd], [120, 'm', null], key);
    assert.deepEqual(lines, [], key);
  }
});

test('with --local the page may still change the other settings', async () => {
  const { cfg, patch, saved } = await settingsSetup({ page: { model: 'opus' }, local: true });
  const r = await patch({ pollSec: 60 });
  assert.equal(r.status, 200);
  assert.deepEqual([cfg.pollSec, cfg.model], [60, 'm']);
  assert.deepEqual(JSON.parse(saved()), { model: 'opus', pollSec: 60 });
});

test('with --local a reset of the model is 400, and local.web.json keeps it for the next Claude run', async () => {
  const { reset, saved } = await settingsSetup({ page: { model: 'opus' }, local: true });
  const before = saved();
  assert.deepEqual(await reset('model'), { status: 400, body: { error: 'model is set by the local block in local.mjs while the factory runs with --local' } });
  assert.equal(saved(), before);
});

test('with --local the settings route shows the local model and budget, from local.mjs and not editable', async () => {
  const { get } = await settingsSetup({ page: { model: 'opus', maxBudgetUsd: 5 }, local: true });
  const r = await get();
  assert.deepEqual(entry(r, 'model'), { key: 'model', value: 'm', source: 'local', editable: false, applies: 'next session', fileValue: 'm' });
  assert.deepEqual(entry(r, 'maxBudgetUsd'), { key: 'maxBudgetUsd', value: null, source: 'local', editable: false, applies: 'next session', fileValue: null });
});

test('a value of the wrong type is 400 with what is allowed, and nothing is saved', async () => {
  const { cfg, patch, saved } = await settingsSetup();
  assert.deepEqual(await patch({ maxParallel: 0 }), { status: 400, body: { error: 'maxParallel must be a whole number of at least 1' } });
  assert.deepEqual(await patch({ model: '' }), { status: 400, body: { error: 'model must be a model name' } });
  assert.equal(saved(), null);
  assert.equal(cfg.maxParallel, config.maxParallel);
});

test('a change that breaks sessionIdleMin > commandMaxMin is 400 with the startup message, and nothing is saved', async () => {
  const { cfg, patch, saved } = await settingsSetup();
  const r = await patch({ sessionIdleMin: 20 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^sessionIdleMin \(20\) must be above commandMaxMin \(20\): a command that runs prints no new step/);
  assert.equal(saved(), null);
  assert.equal(cfg.sessionIdleMin, config.sessionIdleMin);
});

test('a page change of sessionIdleMin that is too low names local.web.json', async () => {
  const { patch } = await settingsSetup();
  assert.match((await patch({ sessionIdleMin: 20 })).body.error, /Raise sessionIdleMin in local\.web\.json$/);
});

test('resetting a page change to a target sessionIdleMin that is too low names the target file', async () => {
  const { reset } = await settingsSetup({ page: { sessionIdleMin: 30 }, target: { sessionIdleMin: 20 } });
  const r = await reset('sessionIdleMin');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Raise sessionIdleMin in targets\/web\.mjs$/);
});

test('a change body that is not an object with at least one setting is 400', async () => {
  const { patch, saved } = await settingsSetup();
  for (const body of [null, [], 'x', {}]) {
    assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(saved(), null);
});

test('the file is written whole or not at all: a failing write leaves the old file, no temp file and the running settings as they were', async () => {
  const writeFile = (/** @type {string} */ path, /** @type {string} */ text) => {
    writeFileSync(path, text.slice(0, 5));
    throw new Error('disk full');
  };
  const { cfg, dir, patch, saved, lines } = await settingsSetup({ page: { maxParallel: 4 }, writeFile });
  const before = saved();
  const r = await patch({ pollSec: 60 });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /^could not save local\.web\.json: disk full/);
  assert.equal(saved(), before);
  assert.deepEqual(readdirSync(dir).sort(), ['local.mjs', 'local.web.json', 'targets']);
  assert.equal(cfg.pollSec, 120);
  assert.deepEqual(lines, []);
});

test('a reset takes the setting out of local.web.json and puts the file value back on the running settings', async () => {
  const { cfg, patch, reset, saved, lines } = await settingsSetup({ page: { maxParallel: 4 } });
  await patch({ pollSec: 60 });
  lines.length = 0;
  const r = await reset('pollSec');
  assert.equal(r.status, 200);
  assert.equal(cfg.pollSec, 120);
  assert.deepEqual(JSON.parse(saved()), { maxParallel: 4 });
  assert.deepEqual(entry(r, 'pollSec'), { key: 'pollSec', value: 120, source: 'target', editable: true, applies: 'now', fileValue: 120 });
  assert.deepEqual(lines, ['cockpit: reset pollSec to 120']);
});

test('a reset of maxParallelChecks leaves the running value and needs no restart when it matches the file again', async () => {
  const { cfg, patch, reset } = await settingsSetup();
  await patch({ maxParallelChecks: 3 });
  const r = await reset('maxParallelChecks');
  assert.equal(cfg.maxParallelChecks, 1);
  assert.deepEqual(r.body.restartNeeded, []);
});

test('a reset of a setting the page did not set is 404, and of one it may not change is 400', async () => {
  const { reset, saved } = await settingsSetup();
  assert.deepEqual(await reset('pollSec'), { status: 404, body: { error: 'pollSec is not changed on the page' } });
  assert.deepEqual(await reset('owner'), { status: 400, body: { error: 'owner can only be changed in the file' } });
  assert.equal(saved(), null);
});

test('the access route gives both links and the fingerprint with the home network', async () => {
  const access = () => ({ url: 'http://127.0.0.1:7777', lanUrl: 'https://192.168.1.20:7777', lanLink: 'https://192.168.1.20:7777/?t=tok', fingerprint: 'AB:CD' });
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: config, gh: {}, board: {}, log: () => {}, ws: {}, access }));
  assert.deepEqual(await routes['GET /api/access']({ params: {}, body: {}, query: new URLSearchParams() }),
    { status: 200, body: { local: 'http://127.0.0.1:7777', home: 'https://192.168.1.20:7777', homeLink: 'https://192.168.1.20:7777/?t=tok', fingerprint: 'AB:CD' } });
});

test('the access route gives the local link only without the home network', async () => {
  const access = () => ({ url: 'http://127.0.0.1:7777', lanUrl: null, lanLink: null, fingerprint: 'AB:CD' });
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: config, gh: {}, board: {}, log: () => {}, ws: {}, access }));
  assert.deepEqual(await routes['GET /api/access']({ params: {}, body: {}, query: new URLSearchParams() }),
    { status: 200, body: { local: 'http://127.0.0.1:7777', home: null, homeLink: null, fingerprint: null } });
});

/**
 * Every cockpit read over one fake gh that counts each of its reads: the inbox, the history list, #7's history and the
 * stats. #7 waits after a stop, #8 waits for a setup approval, #9 is a ready issue. The clock stays still, so every kept
 * read is within its time. `write` is every gh write (comment, add and remove a label), one that does nothing when left out.
 */
async function writesSetup(write = async () => {}) {
  const runDir = tempDir('cockpit-writes-');
  const cfg = { ...config, repo: 'me/web', runDir, protectedFiles: ['package.json'] };
  const logs7 = join(runDir, 'logs', 'issue-7');
  mkdirSync(logs7, { recursive: true });
  writeFileSync(join(logs7, 'steps.jsonl'), `${JSON.stringify({ step: 'setup', start: '2026-11-01T00:00:00Z', ms: 1000, ok: true, stage: 'implement' })}\n`);
  const candidates = [
    { number: 7, kind: 'issue', title: 'Item 7', body: '', labels: [cfg.states.needsHuman], headRef: null, assignees: [cfg.owner],
      comments: [{ author: cfg.owner, body: stopped('implement', 'It broke.', cfg.states.needsHuman), at: '2026-11-01T01:00:00Z' }] },
    { number: 8, kind: 'issue', title: 'Item 8', body: '', labels: [cfg.states.needsHuman], headRef: null, assignees: [cfg.owner],
      comments: [{ author: cfg.owner, body: await beforeSetup(cfg), at: '2026-11-01T01:00:00Z' }] },
  ];
  const open = { number: 9, title: 'Issue 9', url: 'https://github.com/me/web/issues/9', body: 'Do it.', labels: [], blockedBy: [],
    subIssues: { total: 0, completed: 0 }, pullRequests: [], priority: null, effort: null };
  /** @type {Record<string, number>} */
  const reads = {};
  const count = (what, answer) => async () => { reads[what] = (reads[what] ?? 0) + 1; return answer; };
  const gh = {
    listCandidates: count('candidates', candidates), listOpenIssues: count('open', [open]),
    listAllIssueComments: count('all comments', []), listIssueTitles: count('titles', [{ number: 7, title: 'Item 7' }]),
    listIssueComments: count('issue comments', []), listIssueLabelEvents: count('issue events', []), issueTitle: count('title', 'Item 7'),
    listAllPullRequests: count('pull requests', []), listLabelEvents: count('label events', []),
    comment: write, addLabel: write, removeLabel: write,
  };
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh, board: {}, log: () => {}, ws: {}, now: () => 1_000_000 }));
  const call = (route, params = {}, body = {}) => /** @type {any} */ (routes[route]({ params, body, query: new URLSearchParams() }));
  const readAll = async () => {
    for (const r of [await call('GET /api/inbox'), await call('GET /api/history'), await call('GET /api/history/:issue', { issue: 7 }), await call('GET /api/stats')])
      assert.equal(r.status, 200);
  };
  return { call, readAll, reads };
}

for (const [what, route, params, body] of /** @type {[string, string, any, any][]} */ ([
  ['a retry', 'POST /api/items/:n/retry', { n: 7 }, {}],
  ['an approve', 'POST /api/issues/:n/approve', { n: 9 }, { stage: 'implement' }],
  ['a backlog change', 'POST /api/issues/:n/backlog', { n: 9 }, { backlog: true }],
  ['a setup approval', 'POST /api/items/:n/approve-setup', { n: 8 }, { sha: SHA }],
])) {
  test(`after ${what}, the inbox, the history list, an issue's history and the stats read GitHub again within their time`, async () => {
    const { call, readAll, reads } = await writesSetup();
    await readAll();
    await readAll();
    const before = { ...reads };
    const w = await call(route, params, body);
    assert.equal(w.status, 200, JSON.stringify(w.body));
    const written = { ...reads };
    await readAll();
    const again = Object.keys(before).filter((k) => reads[k] > written[k]).sort();
    assert.deepEqual(again, ['all comments', 'candidates', 'issue comments', 'issue events', 'label events', 'open', 'pull requests', 'title', 'titles']);
  });
}

for (const [what, route, params, body] of /** @type {[string, string, any, any][]} */ ([
  ['a retry', 'POST /api/items/:n/retry', { n: 7 }, {}],
  ['an approve', 'POST /api/issues/:n/approve', { n: 9 }, { stage: 'implement' }],
  ['a backlog change', 'POST /api/issues/:n/backlog', { n: 9 }, { backlog: true }],
  ['a setup approval', 'POST /api/items/:n/approve-setup', { n: 8 }, { sha: SHA }],
])) {
  for (const fails of [false, true]) {
    test(`reads made while ${what} is on GitHub are not kept once it ${fails ? 'failed' : 'is done'}`, async () => {
      /** @type {() => void} */
      let started = () => {};
      const writing = new Promise((resolve) => { started = () => resolve(undefined); });
      /** @type {() => void} */
      let finish = () => {};
      const held = new Promise((resolve) => { finish = () => resolve(undefined); });
      let first = true;
      const { call, readAll, reads } = await writesSetup(async () => {
        if (!first) return;
        first = false;
        started();
        await held;
        if (fails) throw new Error('HTTP 502');
      });
      await readAll();
      const pending = call(route, params, body);
      await writing;
      await readAll();
      finish();
      const w = await pending;
      assert.equal(w.status, fails ? 502 : 200, JSON.stringify(w.body));
      const written = { ...reads };
      await readAll();
      const again = Object.keys(written).filter((k) => reads[k] > written[k]).sort();
      assert.deepEqual(again, ['all comments', 'candidates', 'issue comments', 'issue events', 'label events', 'open', 'pull requests', 'title', 'titles']);
    });
  }
}

test('a refused write keeps the kept reads', async () => {
  const { call, readAll, reads } = await writesSetup();
  await readAll();
  const before = { ...reads };
  assert.equal((await call('POST /api/issues/:n/backlog', { n: 9 }, { backlog: false })).status, 409);
  await readAll();
  assert.equal(reads['all comments'], before['all comments']);
  assert.equal(reads['issue comments'], before['issue comments']);
});

test('the page chooses a private source\'s way for the next run, and a reset gives back the target\'s (ADR 0013)', async () => {
  const A = 'https://github.com/me/lib-a', B = 'https://github.com/me/lib-b';
  const target = { privateSources: [{ url: A, via: 'mirror' }, { url: B, via: 'token' }], setupTokenFile: '~/token' };
  const { cfg, get, patch, reset, saved, lines } = await settingsSetup({ target });
  assert.deepEqual(entry(await get(), 'privateSourceWays'), { key: 'privateSourceWays', value: {}, source: 'default', editable: true, applies: 'next run', fileValue: {} });
  assert.equal((await patch({ privateSourceWays: { [A]: 'token' } })).status, 200);
  assert.deepEqual(JSON.parse(/** @type {string} */ (saved())), { privateSourceWays: { [A]: 'token' } });
  assert.deepEqual(sourceLines(cfg), [`setup takes ${A} by token (chosen on the cockpit page)`, `setup takes ${B} by token`]);
  assert.ok(lines.includes(`cockpit: set privateSourceWays to {"${A}":"token"}`), lines.join('\n'));
  const unknown = await patch({ privateSourceWays: { 'https://github.com/me/other': 'mirror' } });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.error, /privateSourceWays: https:\/\/github\.com\/me\/other is in no target's privateSources \(local\.web\.json\)/);
  assert.match((await patch({ privateSourceWays: { [A]: 'ftp' } })).body.error, /privateSourceWays must map private source URLs to a way: mirror or token/);
  assert.equal((await reset('privateSourceWays')).status, 200);
  assert.deepEqual(cfg.privateSourceWays, {});
  assert.deepEqual(sourceLines(cfg), [`setup takes ${A} by mirror`, `setup takes ${B} by token`]);
});

test('the page cannot choose token for a source while setupTokenFile is not set', async () => {
  const A = 'https://github.com/me/lib-a';
  const { patch } = await settingsSetup({ target: { privateSources: [{ url: A, via: 'mirror' }] } });
  const r = await patch({ privateSourceWays: { [A]: 'token' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /privateSourceWays: privateSources: https:\/\/github\.com\/me\/lib-a has via token, which needs setupTokenFile in local\.mjs/);
});

/**
 * The routes of one factory with two targets, web (me/web) and api (me/api), over one fake gh that answers by the repo it
 * is asked about. Each has #12 stopped, run at the same time from its log, with a pull request 30 (web) or 60 (api)
 * minutes after, and its own open issue (#30, #31). `writes` has each gh write as [repo, what, n]; `stops` each board's
 * stops as [target, n]. A repo in `failing` fails every read. The clock is Wednesday 4 November 2026, noon, local time.
 * @param {{ failing?: string[] }} [opts]
 */
function twoTargets({ failing = [] } = {}) {
  const at = (d, h = 0, m = 0) => new Date(2026, 10, d, h, m).getTime(), iso = (ms) => new Date(ms).toISOString();
  const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  const cfgs = [['web', 'me/web', 30], ['api', 'me/api', 60]].map(([target, repo, toPr]) => {
    const runDir = tempDir(`cockpit-${target}-`);
    const logs = join(runDir, 'logs', 'issue-12');
    put(logPath(logs, 1, 'implement', at(3, 10, 1)), JSON.stringify({ type: 'result', num_turns: 3, total_cost_usd: 0.5, duration_ms: 60_000 }));
    put(join(logs, 'steps.jsonl'), `${JSON.stringify({ step: 'setup', start: iso(at(3, 10)), ms: 1000, ok: true, stage: 'implement' })}\n`);
    return { ...config, target, repo, runDir, toPr: Number(toPr) };
  });
  /** @type {any[][]} */
  const writes = [];
  /** @type {any[][]} */
  const stops = [];
  const of = (cfg) => {
    if (failing.includes(cfg.repo)) throw new Error(`${cfg.repo} is down`);
    const stop = stopped('implement', 'It broke.', cfg.states.needsHuman);
    return {
      candidates: [{ number: 12, kind: 'issue', title: `Item 12 of ${cfg.target}`, body: '', labels: [cfg.states.needsHuman], headRef: null, assignees: [cfg.owner],
        comments: [{ author: cfg.owner, body: stop, at: iso(at(3, 10, 40)) }] }],
      open: [{ number: cfg.target === 'web' ? 30 : 31, title: 'Open', url: `https://github.com/${cfg.repo}/issues/30`, body: 'Do it.', labels: [], blockedBy: [],
        subIssues: { total: 0, completed: 0 }, pullRequests: [], priority: null, effort: null, assignees: [cfg.owner] }],
      comments: [{ author: cfg.owner, body: stop, at: iso(at(3, 10, 40)), on: 12 }],
      prs: [{ number: 20, ref: 'factory/issue-12', repo: cfg.repo, state: 'open', merged: false, at: iso(at(3, 10) + cfg.toPr * 60_000), mergedAt: null, title: 't', body: '', draft: false, author: cfg.owner }],
      events: [{ issue: 12, event: 'labeled', at: iso(at(4, 10)) }],
    };
  };
  const write = (what) => async (cfg, n) => { writes.push([cfg.repo, what, n]); };
  const gh = {
    listCandidates: async (cfg) => of(cfg).candidates, listOpenIssues: async (cfg) => of(cfg).open,
    listAllIssueComments: async (cfg) => of(cfg).comments, listIssueTitles: async (cfg) => [{ number: 12, title: `Item 12 of ${cfg.target}` }],
    listIssueComments: async (cfg) => of(cfg).comments, listIssueLabelEvents: async (cfg) => of(cfg).events, issueTitle: async (cfg) => `Item 12 of ${cfg.target}`,
    listAllPullRequests: async (cfg) => of(cfg).prs, listLabelEvents: async (cfg) => of(cfg).events,
    pullRequestMerge: async () => ({ mergedAt: null, mergedBy: null }), repoName: async (cfg) => cfg.repo,
    comment: write('comment'), addLabel: write('addLabel'), removeLabel: write('removeLabel'),
  };
  const now = () => at(4, 12);
  const targets = cfgs.map((cfg) => ({ cfg: /** @type {any} */ (cfg), ...targetCockpit(/** @type {any} */ ({ cfg, gh, now, log: () => {}, ws: {},
    board: { stop: (n) => { stops.push([cfg.target, n]); return true; } } })) }));
  const routes = cockpitTargets({ targets, now });
  const call = async (route, params = {}, body = {}, q = '') => /** @type {any} */ (await routes[route]({ params, body, query: new URLSearchParams(q) }));
  return { routes, call, writes, stops };
}

test('with two targets, a retry on #12 of one target posts only in its repo', async () => {
  const { call, writes } = twoTargets();
  const r = await call('POST /api/items/:target/:n/retry', { target: 'api', n: 12 }, {});
  assert.deepEqual(r, { status: 200, body: { retried: 12 } });
  assert.deepEqual(writes, [['me/api', 'removeLabel', 12]]);
});

test('with two targets, a stop on #12 of one target stops only its board', async () => {
  const { call, stops } = twoTargets();
  assert.equal((await call('POST /api/runs/:target/:issue/stop', { target: 'web', issue: 12 })).status, 200);
  assert.deepEqual(stops, [['web', 12]]);
});

test('every route that names an item goes to its target, and an unknown target is a 404', async () => {
  const { routes, call, writes } = twoTargets();
  const named = ['POST /api/runs/:target/:issue/stop', 'POST /api/items/:target/:n/retry', 'POST /api/issues/:target/:n/approve',
    'POST /api/issues/:target/:n/backlog', 'GET /api/items/:target/:n/setup-diff', 'POST /api/items/:target/:n/approve-setup', 'GET /api/history/:target/:issue',
    'GET /api/runs/:target/:issue/refusals'];
  assert.deepEqual(Object.keys(routes).filter((k) => k.includes(':target')).sort(), [...named].sort());
  for (const route of named) {
    assert.deepEqual(await call(route, { target: 'nope', n: 12, issue: 12 }, { stage: 'implement' }), { status: 404, body: { error: 'the factory has no target named nope' } }, route);
  }
  assert.deepEqual(writes, []);
});

test('the item routes without a target are gone; the factory stop, settings and access stay', () => {
  const { routes } = twoTargets();
  for (const old of ['POST /api/runs/:issue/stop', 'POST /api/items/:n/retry', 'POST /api/issues/:n/approve', 'POST /api/issues/:n/backlog',
    'GET /api/items/:n/setup-diff', 'POST /api/items/:n/approve-setup', 'GET /api/history/:issue']) assert.equal(old in routes, false, old);
  for (const kept of ['POST /api/factory/stop', 'GET /api/access', 'GET /api/settings', 'PATCH /api/settings', 'DELETE /api/settings/:key']) assert.equal(kept in routes, true, kept);
});

test("the inbox lists both targets' items, each with its target and repo", async () => {
  const { call } = twoTargets();
  const r = await call('GET /api/inbox');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stopped.map((s) => [s.target, s.repo, s.number, s.title]), [['web', 'me/web', 12, 'Item 12 of web'], ['api', 'me/api', 12, 'Item 12 of api']]);
  assert.deepEqual(r.body.ready.map((s) => [s.target, s.repo, s.number]), [['web', 'me/web', 30], ['api', 'me/api', 31]]);
  assert.deepEqual(r.body.failed, []);
});

test('the inbox keeps the open issues by target, so the same number in two targets stays apart', async () => {
  const { call } = twoTargets();
  const r = await call('GET /api/inbox');
  assert.deepEqual(r.body.open, { web: [30], api: [31] });
});

test("the history lists both targets' runs, each with its target and repo, and one run's history comes from its target", async () => {
  const { call } = twoTargets();
  const list = await call('GET /api/history');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.runs.map((x) => [x.target, x.repo, x.issue, x.title]).sort(), [['api', 'me/api', 12, 'Item 12 of api'], ['web', 'me/web', 12, 'Item 12 of web']]);
  assert.deepEqual(list.body.failed, []);
  const one = await call('GET /api/history/:target/:issue', { target: 'api', issue: 12 });
  assert.deepEqual([one.status, one.body.title], [200, 'Item 12 of api']);
});

test('the stats of both targets are one set of numbers, worked out together; ?target= gives one target\'s', async () => {
  const { call } = twoTargets();
  const both = await call('GET /api/stats', {}, {}, 'days=7');
  assert.equal(both.status, 200);
  assert.equal(both.body.days, 7);
  assert.deepEqual(both.body.totals, { pullRequests: 2, merged: 0, stops: 2, costUsd: 1, medianToPrMs: 45 * 60_000 });
  assert.deepEqual(both.body.rework, { issues: 2, reworked: 0 });
  assert.deepEqual(both.body.timeByWeek.at(-1), { week: '2026-W45', machineMs: 120_000, waitingMs: 2 * 3_600_000, waitingItems: 2 });
  assert.deepEqual(both.body.failed, []);
  const api = await call('GET /api/stats', {}, {}, 'days=7&target=api');
  assert.equal(api.status, 200);
  assert.deepEqual(api.body.totals, { pullRequests: 1, merged: 0, stops: 1, costUsd: 0.5, medianToPrMs: 60 * 60_000 });
  assert.deepEqual(await call('GET /api/stats', {}, {}, 'target=nope'), { status: 404, body: { error: 'the factory has no target named nope' } });
  assert.deepEqual(await call('GET /api/stats', {}, {}, 'days=0'), { status: 400, body: { error: 'days must be a whole number from 1 to 365' } });
});

test('when GitHub fails for one target, the inbox, history and stats answer with the other and name the failed one', async () => {
  const { call } = twoTargets({ failing: ['me/api'] });
  const failed = [{ target: 'api', error: 'could not read GitHub: me/api is down' }];
  const inbox = await call('GET /api/inbox');
  assert.equal(inbox.status, 200);
  assert.deepEqual([inbox.body.stopped.map((s) => s.target), inbox.body.failed], [['web'], failed]);
  const history = await call('GET /api/history');
  assert.equal(history.status, 200);
  assert.deepEqual([history.body.runs.map((x) => x.target), history.body.failed], [['web'], failed]);
  const stats = await call('GET /api/stats');
  assert.equal(stats.status, 200);
  assert.deepEqual([stats.body.totals.pullRequests, stats.body.failed], [1, failed]);
});

test('when GitHub fails for every target, the inbox, history and stats are a 502', async () => {
  const { call } = twoTargets({ failing: ['me/web', 'me/api'] });
  for (const route of ['GET /api/inbox', 'GET /api/history', 'GET /api/stats']) {
    assert.deepEqual(await call(route), { status: 502, body: { error: 'could not read GitHub: me/web is down' } }, route);
  }
});

test('a bad query on the merged history is a 400, as with one target', async () => {
  const { call } = twoTargets();
  assert.deepEqual((await call('GET /api/history', {}, {}, 'stage=nope')).status, 400);
});

// local.web.json is one file for every target: a way chosen for one target's source is not refused by another
// that does not list it; a URL no target lists is (ADR 0013).
test("with several targets, the page's way for one target's private source applies there only, and a URL no target lists is refused", async () => {
  const A = 'https://github.com/me/lib-a', B = 'https://github.com/me/lib-b';
  const dir = tempDir('cockpit-sources-several-');
  mkdirSync(join(dir, 'targets'));
  writeFileSync(join(dir, 'local.mjs'), "export default { owner: 'alex' };\n");
  writeFileSync(join(dir, 'targets', 'web.mjs'), `export default ${JSON.stringify({ repo: 'me/web', baseBranch: 'main', privateSources: [{ url: A, via: 'mirror' }] })};\n`);
  writeFileSync(join(dir, 'targets', 'api.mjs'), `export default ${JSON.stringify({ repo: 'me/api', baseBranch: 'main', privateSources: [{ url: B, via: 'mirror' }], setupTokenFile: '~/token' })};\n`);
  const [web, api] = await Promise.all(['web', 'api'].map((n) => readSettings(n, { factoryRoot: dir })));
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: web.cfg, gh: {}, board: {}, log: () => {}, ws: {}, settings: { dir, file: web.file, layers: web.layers, others: [api] } }));
  const patch = async (body) => /** @type {any} */ (await routes['PATCH /api/settings']({ params: {}, body, query: new URLSearchParams() }));
  assert.equal((await patch({ privateSourceWays: { [B]: 'token' } })).status, 200);
  assert.deepEqual([sourceLines(web.cfg), sourceLines(api.cfg)], [[`setup takes ${A} by mirror`], [`setup takes ${B} by token (chosen on the cockpit page)`]]);
  const refused = await patch({ privateSourceWays: { [A]: 'token' } });
  assert.match(refused.body.error, /^privateSourceWays: privateSources: https:\/\/github\.com\/me\/lib-a has via token, which needs setupTokenFile/, 'judged by the target that lists it');
  const unknown = await patch({ privateSourceWays: { [B]: 'token', 'https://github.com/me/other': 'mirror' } });
  assert.deepEqual([unknown.status, unknown.body.error], [400, "privateSourceWays: https://github.com/me/other is in no target's privateSources (local.web.json)"]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'local.web.json'), 'utf8')), { privateSourceWays: { [B]: 'token' } });
});

// Two targets served by one factory: the settings page changes both. api sets its own model and command ceiling.
async function sharedSettings() {
  const dir = tempDir('cockpit-settings-several-');
  mkdirSync(join(dir, 'targets'));
  writeFileSync(join(dir, 'local.mjs'), "export default { owner: 'alex' };\n");
  writeFileSync(join(dir, 'targets', 'web.mjs'), "export default { repo: 'me/web', baseBranch: 'main' };\n");
  writeFileSync(join(dir, 'targets', 'api.mjs'), "export default { repo: 'me/api', baseBranch: 'main', model: 'api-model', commandMaxMin: 40, sessionIdleMin: 50 };\n");
  const [web, api] = await Promise.all(['web', 'api'].map((n) => readSettings(n, { factoryRoot: dir })));
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg: web.cfg, gh: {}, board: {}, log: () => {}, ws: {}, settings: { dir, file: web.file, layers: web.layers, others: [api] } }));
  const call = async (route, req = {}) => /** @type {any} */ (await routes[route]({ params: {}, body: {}, query: new URLSearchParams(), ...req }));
  return { dir, web: web.cfg, api: api.cfg, patch: (body) => call('PATCH /api/settings', { body }), reset: (key) => call('DELETE /api/settings/:key', { params: { key } }) };
}
test('with several targets, a changed setting goes on every target, and a reset gives each its own file value back', async () => {
  const { web, api, patch, reset } = await sharedSettings();
  const before = web.model;
  assert.equal((await patch({ model: 'haiku', maxParallel: 5 })).status, 200);
  assert.deepEqual([web.model, api.model, web.maxParallel, api.maxParallel], ['haiku', 'haiku', 5, 5]);
  assert.equal((await reset('model')).status, 200);
  assert.deepEqual([web.model, api.model], [before, 'api-model']);
});
test('with several targets, a change one of them cannot take is refused for all, and nothing is saved', async () => {
  const { dir, web, api, patch } = await sharedSettings();
  const r = await patch({ sessionIdleMin: 30 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^api: sessionIdleMin \(30\) must be above commandMaxMin \(40\)/);
  assert.deepEqual([web.sessionIdleMin, api.sessionIdleMin], [25, 50]);
  assert.equal(existsSync(join(dir, 'local.web.json')), false);
});

/**
 * The routes of a factory that serves web, with the other targets of its folder: paused, broken (its settings are wrong)
 * and idle (not named at the start). `state` is what the factory says of web.
 */
async function targetsRoute(state = undefined) {
  const dir = tempDir('cockpit-targets-');
  mkdirSync(join(dir, 'targets'));
  writeFileSync(join(dir, 'local.mjs'), "export default { owner: 'alex', targets: { web: { autoMerge: true }, paused: { paused: true } } };\n");
  const files = { web: { repo: 'me/web', baseBranch: 'main', setup: [['npm', ['ci']]], env: { TOKEN: 'secret-1' } }, paused: { repo: 'me/paused', baseBranch: 'dev', pollSec: 9 },
    broken: { repo: 'me/broken' }, idle: { repo: 'me/idle', baseBranch: 'main' } };
  for (const [name, fields] of Object.entries(files)) writeFileSync(join(dir, 'targets', `${name}.mjs`), `export default ${JSON.stringify(fields)};\n`);
  const { cfg, layers } = await readSettings('web', { factoryRoot: dir });
  const deps = /** @type {any} */ ({ cfg, gh: {}, board: {}, log: () => {}, ws: {} });
  const routes = cockpitTargets({ targets: [{ cfg, layers, state, warnings: () => ['setup runs with the full network'], ...targetCockpit(deps) }],
    others: await readOthers(['web'], { factoryRoot: dir }) });
  const { status, body } = /** @type {any} */ (await routes['GET /api/targets']({ params: {}, body: {}, query: new URLSearchParams() }));
  assert.equal(status, 200);
  return Object.fromEntries(body.targets.map((t) => [t.target, t]));
}

test('the targets route lists a served, a paused and a left-out target with their states and warnings', async () => {
  const t = await targetsRoute();
  const shown = ({ repo, baseBranch, state, error, warnings }) => ({ repo, baseBranch, state, error, warnings });
  assert.deepEqual(Object.keys(t), ['web', 'broken', 'idle', 'paused']);
  assert.deepEqual(shown(t.web), { repo: 'me/web', baseBranch: 'main', state: 'running', error: null, warnings: ['setup runs with the full network'] });
  assert.deepEqual(shown(t.paused), { repo: 'me/paused', baseBranch: 'dev', state: 'paused', error: null,
    warnings: ["targets/paused.mjs sets pollSec, which is the factory's for every target: set it in local.mjs"] });
  assert.deepEqual(shown(t.broken), { repo: null, baseBranch: null, state: 'left out', error: 'target broken: repo and baseBranch are required', warnings: [] });
  assert.deepEqual(shown(t.idle), { repo: 'me/idle', baseBranch: 'main', state: 'left out', error: null, warnings: [] });
});

test('the targets route gives a halted target and one left out at startup with their error', async () => {
  for (const state of /** @type {const} */ (['halted', 'left out'])) {
    const { web } = await targetsRoute(() => ({ state, error: 'git fetch failed' }));
    assert.deepEqual([web.state, web.error], [state, 'git fetch failed']);
  }
});

test("the targets route gives each target's shown-only settings with their source, without secrets, page settings or factory-wide ones", async () => {
  const { web, broken } = await targetsRoute();
  const of = (key) => web.settings.find((s) => s.key === key);
  assert.deepEqual(of('setup'), { key: 'setup', value: [['npm', ['ci']]], source: 'target' });
  assert.deepEqual(of('autoMerge'), { key: 'autoMerge', value: true, source: 'local' });
  assert.deepEqual(of('env').value, { TOKEN: '…' });
  for (const key of ['model', 'pollSec', 'owner', 'bot', 'webPort', 'webHost', 'local', 'target', 'repo', 'baseBranch']) assert.equal(of(key), undefined, key);
  assert.deepEqual(broken.settings, []);
});

test("the refusals route gives the newest run's refused tool calls from its logs alone, as many as its history counts", async () => {
  const runDir = tempDir('cockpit-refusals-');
  const cfg = { ...config, repo: 'me/web', runDir }, dir = join(runDir, 'logs', 'issue-7');
  const refused = (tool, path, id) => ({ tool_name: tool, tool_use_id: id, tool_input: { file_path: path } });
  const result = (...denials) => JSON.stringify({ type: 'result', num_turns: 1, permission_denials: denials });
  const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  put(logPath(dir, 1, 'implement', 1000), result(refused('Write', '/tmp/x/edit.py', 'w')));
  put(logPath(dir, 1, 'rework', 5000), `${JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'b', message: 'No.' })}\n--- stderr ---\nkilled\n`);
  put(logPath(dir, 2, 'review', 6000), result(refused('Read', '/tmp/x/web.diff', 'r1'), refused('Read', '/tmp/x/web.diff', 'r2')));
  // No gh at all: the route reads only the logs.
  const routes = cockpitRoutes(/** @type {any} */ ({ cfg, gh: {}, board: {}, log: () => {}, ws: {} }));
  const call = async (issue) => /** @type {any} */ (await routes['GET /api/runs/:issue/refusals']({ params: { issue }, body: {}, query: new URLSearchParams() }));
  const read = { stage: 'review', session: 'review', tool: 'Read', input: '/tmp/x/web.diff', reason: null };
  assert.deepEqual(await call(7), { status: 200, body: { refusals: [{ stage: 'review', session: 'rework', tool: 'Bash', input: '', reason: 'No.' }, read, read] } });
  assert.deepEqual(historyList(join(runDir, 'logs')).map((r) => r.usage.denials), [3, 1]);
  assert.deepEqual(await call(8), { status: 404, body: { error: '#8 has no run logs' } });
});
