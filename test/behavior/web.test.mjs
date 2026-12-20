// The cockpit page starts with the factory unless webPort is null: a link in the terminal, the live state behind it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './world.mjs';
import { tempDir } from '../fakes/tmp.mjs';
import { POSIX_MODES } from '../fakes/platform.mjs';
import { gate, clean, implement, settled, ok, factoryComments, polls } from './steps.mjs';

// A private address no network interface of this machine has: webHost must be private, and some
// machines hold any fixed one (WSL keeps 10.255.255.254 on its loopback).
const ABSENT = (() => {
  const held = new Set(Object.values(networkInterfaces()).flat().map((i) => i?.address));
  for (let n = 254; n > 0; n -= 1) if (!held.has(`10.255.255.${n}`)) return `10.255.255.${n}`;
  throw new Error('every address in 10.255.255.0/24 is on an interface here');
})();

const LINK = /cockpit: (http:\/\/127\.0\.0\.1:\d+\/\?t=([0-9a-f]{64}))/;

/** Every file under `dir`, without following links. */
function files(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** Reads `state` events from an open stream into `got` until the stream ends. */
async function collect(res, got) {
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      for (let at = buf.indexOf('\n\n'); at >= 0; at = buf.indexOf('\n\n')) {
        const block = buf.slice(0, at);
        buf = buf.slice(at + 2);
        const lines = block.split('\n');
        if (lines.includes('event: state')) got.push(lines.find((l) => l.startsWith('data: ')).slice(6));
      }
    }
  } catch {}
}

test('with webPort set, the terminal prints a link to the cockpit, which streams the run without the token', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), clean]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const [, link, token] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const hello = await fetch(link, { redirect: 'manual' });
    assert.equal(hello.status, 302);
    const cookie = hello.headers.get('set-cookie')?.split(';')[0];
    assert.equal(cookie, `cockpit-${new URL(link).port}=${token}`);
    const stream = await fetch(new URL('/api/events', link), { headers: { cookie: /** @type {string} */ (cookie) } });
    assert.equal(stream.status, 200);
    /** @type {string[]} */
    const got = [];
    const reading = collect(stream, got);
    const runOf = (data) => JSON.parse(data).runs.find((r) => r.issue === n);
    await w.until(() => got.some((d) => runOf(d)?.status === 'done'), 20000, 'a state with the run done');
    assert.ok(got.some((d) => runOf(d)?.stage === 'implement'), 'a state shows the run in stage implement');
    await w.until(settled(w, n, 'agent:done'), 20000, 'agent:done');
    f.signal('SIGINT'); await f.exited;
    await reading;
    for (const d of got) assert.ok(!d.includes(token), 'a state event holds the token');
    for (const file of files(w.runDir)) {
      if (statSync(file).size > 5_000_000) continue;
      assert.ok(!readFileSync(file).includes(token), `${file} holds the token`);
    }
  } finally { w.close(); }
});

test('without webPort no cockpit line is printed', async () => {
  const w = await world();
  try {
    const f = w.start();
    await w.until(() => /factory started/.test(f.output()) && /eligible/.test(f.output()), 20000, 'the first poll');
    assert.doesNotMatch(f.output(), /cockpit:/);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('a port in use gives a warning and the page starts on a free port instead', async () => {
  const taken = createServer();
  await new Promise((ok) => taken.listen(0, '127.0.0.1', () => ok(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (taken.address()).port;
  const w = await world({ settings: { webPort: port } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), clean]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    assert.match(f.output(), new RegExp(`warning: cockpit port ${port} is in use: it runs on a free port instead`));
    // The world sets webPort in its target file, which has a startup warning of its own (ADR 0012).
    const rest = f.output().replace(/^.* demo warning: targets\/demo\.mjs sets webPort, .*\n/m, '');
    assert.doesNotMatch(rest, /home network link|webPort/);
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    assert.notEqual(Number(new URL(link).port), port);
    assert.equal((await fetch(link, { redirect: 'manual' })).status, 302);
    await w.until(settled(w, n, 'agent:done'), 20000, 'agent:done');
    f.signal('SIGINT'); await f.exited;
  } finally {
    w.close();
    taken.close();
  }
});

test('with webHost set, a port in use gives a warning that names webPort and the home network', async () => {
  const taken = createServer();
  await new Promise((ok) => taken.listen(0, '127.0.0.1', () => ok(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (taken.address()).port;
  const w = await world({ settings: { webPort: port, webHost: ABSENT } });
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    assert.match(f.output(), new RegExp(`warning: cockpit port ${port} is in use: it runs on a free port instead`));
    assert.match(f.output(), /home network link changes on every start/);
    assert.match(f.output(), /own `webPort`/);
    f.signal('SIGINT'); await f.exited;
  } finally {
    w.close();
    taken.close();
  }
});

test('without a webPort setting the cockpit starts all the same', async () => {
  const w = await world({ settings: { webPort: undefined } }); // dropped from the settings file: the default applies
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    assert.equal((await fetch(link, { redirect: 'manual' })).status, 302);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('a webHost no interface has gives a warning and the page runs on 127.0.0.1 only', async () => {
  const w = await world({ settings: { webPort: 0, webHost: ABSENT } });
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    assert.match(f.output(), new RegExp(`warning: cockpit not on the home network: no network interface has ${ABSENT.replaceAll('.', '\\.')}`));
    assert.doesNotMatch(f.output(), /cockpit \(home network\)|certificate fingerprint/);
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    assert.equal((await fetch(link, { redirect: 'manual' })).status, 302);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('POST /api/runs/<n>/stop from the page stops the session, and the run parks with "stopped by you", as k does', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), { session: 'implement', placeholders: true, hang: true, output: ok('x') }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
    await w.until(() => w.claudeCalls().some((c) => c.session === 'implement'), 20000, 'the implement session');
    const origin = new URL(link).origin;
    const stop = () => fetch(new URL(`/api/runs/demo/${n}/stop`, link), {
      method: 'POST', body: '{}', headers: { cookie, origin, 'content-type': 'application/json' },
    });
    // The session may take a moment to register its stopper after it starts.
    /** @type {Response | undefined} */
    let last;
    await w.until(async () => {
      last = await stop();
      return last.status !== 409;
    }, 20000, 'the session to accept the stop');
    const res = /** @type {Response} */ (last);
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { stopped: n });
    await w.until(settled(w, n, 'agent:needs-human'), 20000, 'agent:needs-human');
    assert.match(factoryComments(w, n).at(-1).body, /stopped by you during the implement session/i);
    assert.match(f.output(), new RegExp(`#${n}\\s+│ cockpit: stopped`));
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('POST /api/items/<n>/retry with an answer posts it, removes agent:needs-human, and the next poll runs the issue again', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), output: { status: 'incomplete', summary: 'x', detail: 'not yet' } }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(settled(w, n, 'agent:needs-human'), 20000, 'the park');
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
    w.script(n, [gate(90), { session: 'implement', output: ok('Change a') }, clean]);
    const res = await fetch(new URL(`/api/items/demo/${n}/retry`, link), {
      method: 'POST', body: JSON.stringify({ answer: 'Use 2, as the issue says.' }),
      headers: { cookie, origin: new URL(link).origin, 'content-type': 'application/json' },
    });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { retried: n });
    assert.ok(w.item(n).comments.some((c) => c.author === w.state().login && c.body === 'Use 2, as the issue says.'), 'the answer is on the issue');
    assert.ok(!w.item(n).labels.includes('agent:needs-human'));
    await w.until(settled(w, n, 'agent:done'), 20000, 'agent:done after the retry');
    assert.equal(w.claudeCalls().filter((c) => c.issue === n && c.session === 'implement').length, 2);
    assert.match(f.output(), new RegExp(`#${n}\\s+│ cockpit: retried, with an answer`));
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

// ADR 0007 from the page: the owner reads the protected diff from the factory's clone, then approves that commit.
test('GET /api/items/<n>/setup-diff shows the protected change, and POST /api/items/<n>/approve-setup with its sha lets the next run run setup', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    const lock = `${JSON.stringify({ name: 'demo', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'demo', version: '1.0.1' } } }, null, 2)}\n`;
    w.script(n, [gate(90), { session: 'implement', write: { 'package-lock.json': lock, 'src/a.js': 'export const a = 2;\n' }, commit: 'Bump the lockfile',
      output: { status: 'incomplete', summary: 'Stuck', detail: 'Ran out of ideas' } }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(settled(w, n, 'agent:needs-human'), 20000, 'the first park');
    const dir = join(w.runDir, 'worktrees', `issue-${n}`);
    rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
    w.unlabel(n, 'agent:needs-human');
    await w.until(() => factoryComments(w, n).length === 2 && settled(w, n, 'agent:needs-human')(), 20000, 'the stop before setup');
    const sha = /\napprove protected setup ([0-9a-f]{40})\n/.exec(factoryComments(w, n).at(-1).body)?.[1];
    assert.ok(sha);

    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
    const got = await fetch(new URL(`/api/items/demo/${n}/setup-diff`, link), { headers: { cookie } });
    assert.equal(got.status, 200, await got.clone().text());
    const { sha: shown, files, diff } = await got.json();
    assert.equal(shown, sha);
    assert.deepEqual(files, ['protected file changed: package-lock.json']);
    assert.match(diff, /^diff --git a\/package-lock\.json b\/package-lock\.json$/m);
    assert.match(diff, /\+ {6}"version": "1\.0\.1"/);
    assert.doesNotMatch(diff, /src\/a\.js/);

    w.script(n, [gate(90), { session: 'implement', output: { status: 'incomplete', summary: 'Stuck', detail: 'Still no ideas' } }]);
    const res = await fetch(new URL(`/api/items/demo/${n}/approve-setup`, link), {
      method: 'POST', body: JSON.stringify({ sha }), headers: { cookie, origin: new URL(link).origin, 'content-type': 'application/json' },
    });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { approvedSetup: n, sha });
    assert.ok(w.item(n).comments.some((c) => c.author === w.state().login && c.body === `approve protected setup ${sha}`), 'the approval is on the issue');
    // Run 3 stops again for its own reason; what counts is that setup ran first.
    await w.until(() => factoryComments(w, n).length === 3 && settled(w, n, 'agent:needs-human')(), 20000, 'the third park');
    assert.match(factoryComments(w, n).at(-1).body, /Still no ideas/);
    assert.ok(existsSync(join(dir, 'node_modules')), 'setup ran after the approval');
    assert.match(f.output(), new RegExp(`#${n}\\s+│ cockpit: approved setup for ${sha.slice(0, 7)}`));
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('GET /api/history and /api/history/<n> show a past run with its sessions, stage, stop and the wait for the owner', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), output: { status: 'incomplete', summary: 'x', detail: 'not yet' } }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(settled(w, n, 'agent:needs-human'), 20000, 'the park');
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);

    const list = await fetch(new URL('/api/history?stage=implement', link), { headers: { cookie } });
    assert.equal(list.status, 200, await list.clone().text());
    const { runs } = await list.json();
    assert.deepEqual(runs.map((r) => [r.issue, r.index, r.stage, r.outcome.kind, r.sessionCount]), [[n, 1, 'implement', 'stopped', 2]]);

    const one = await fetch(new URL(`/api/history/demo/${n}`, link), { headers: { cookie } });
    assert.equal(one.status, 200, await one.clone().text());
    const [run] = (await one.json()).runs;
    assert.deepEqual(run.sessions.map((s) => [s.name, s.seq, s.confidence]), [['gate', 1, 90], ['implement', 2, null]]);
    assert.deepEqual(run.steps.map((s) => [s.step, s.stage]), [['setup', 'implement']]);
    assert.equal(run.outcome.label, 'agent could not finish');
    assert.equal(run.waits.length, 1);
    assert.equal(run.waits[0].to, null);
    assert.equal((await fetch(new URL(`/api/history/demo/${n + 100}`, link), { headers: { cookie } })).status, 404);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('GET /api/runs/<target>/<n>/refusals lists the refused tool calls the run counts as denied', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    const result = { permission_denials: [{ tool_name: 'Read', tool_use_id: 'r', tool_input: { file_path: '/tmp/x/web.diff' } }] };
    w.script(n, [gate(90), { session: 'implement', output: { status: 'incomplete', summary: 'x', detail: 'not yet' }, result }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(settled(w, n, 'agent:needs-human'), 20000, 'the park');
    assert.match(f.output(), /1 denied/);
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
    const res = await fetch(new URL(`/api/runs/demo/${n}/refusals`, link), { headers: { cookie } });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { refusals: [{ stage: 'implement', session: 'implement', tool: 'Read', input: '/tmp/x/web.diff', reason: null }] });
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('GET /api/settings and /api/access answer from the running factory: its settings without secrets, and its address', async () => {
  const w = await world({ settings: { webPort: 0, pollSec: 3600, env: { SOME_TOKEN: 'hidden-value' } } });
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
    const res = await fetch(new URL('/api/settings', link), { headers: { cookie } });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.doesNotMatch(text, /hidden-value/);
    const { settings } = JSON.parse(text);
    assert.deepEqual(settings.find((s) => s.key === 'pollSec'), { key: 'pollSec', value: 3600, source: 'target', editable: true, applies: 'now', fileValue: 3600 });
    assert.equal(settings.find((s) => s.key === 'env').value.SOME_TOKEN, '…');
    const access = await fetch(new URL('/api/access', link), { headers: { cookie } });
    assert.deepEqual(await access.json(), { local: new URL(link).origin, home: null, homeLink: null, fingerprint: null });
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

/** The cockpit link from the factory's output, and the cookie its token gives. */
async function enter(f) {
  const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
  const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
  return { link, cookie, send: (method, path, body) => fetch(new URL(path, link), {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { cookie, origin: new URL(link).origin, 'content-type': 'application/json' },
  }) };
}

test('GET /api/inbox lists a stopped issue and a ready issue', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const stopped = w.issue({ labels: ['agent:implement'] });
    const ready = w.issue({ title: 'Change b' });
    w.script(stopped, [gate(90), { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), output: { status: 'incomplete', summary: 'x', detail: 'not yet' } }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(settled(w, stopped, 'agent:needs-human'), 20000, 'the park');
    const { link, cookie } = await enter(f);
    const res = await fetch(new URL('/api/inbox', link), { headers: { cookie } });
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.deepEqual(body.stopped.map((s) => s.number), [stopped]);
    assert.deepEqual(body.ready.map((r) => [r.number, r.title]), [[ready, 'Change b']]);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('POST /api/issues/<n>/approve with stage implement adds agent:implement, and the next poll runs the issue', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue();
    w.script(n, [gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), clean]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const { send } = await enter(f);
    const res = await send('POST', `/api/issues/demo/${n}/approve`, { stage: 'implement' });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { approved: n, stage: 'implement' });
    assert.ok(w.item(n).labelEvents.some((e) => e.label === 'agent:implement' && e.actor === w.state().login), 'agent:implement was added');
    await w.until(settled(w, n, 'agent:done'), 20000, 'agent:done after the approval');
    assert.equal(w.claudeCalls().filter((c) => c.issue === n && c.session === 'implement').length, 1);
    assert.match(f.output(), new RegExp(`#${n}\\s+│ cockpit: approved for implement`));
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('POST /api/issues/<n>/backlog puts a ready issue in the backlog on GitHub, out of the inbox\'s ready, and takes it back', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue();
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const { link, cookie, send } = await enter(f);
    const res = await send('POST', `/api/issues/demo/${n}/backlog`, { backlog: true });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { number: n, backlog: true });
    assert.ok(w.item(n).labels.includes('backlog'), 'the backlog label is on the issue');
    const inbox = await (await fetch(new URL('/api/inbox', link), { headers: { cookie } })).json();
    assert.deepEqual(inbox.ready.map((r) => r.number), []);
    assert.deepEqual(inbox.backlog.map((r) => r.number), [n]);
    assert.match(f.output(), new RegExp(`#${n}\\s+│ cockpit: put in the backlog`));
    const again = await send('POST', `/api/issues/demo/${n}/backlog`, { backlog: true });
    assert.equal(again.status, 409);
    assert.deepEqual(await again.json(), { error: `#${n} in the backlog` });
    const back = await send('POST', `/api/issues/demo/${n}/backlog`, { backlog: false });
    assert.equal(back.status, 200, await back.clone().text());
    assert.deepEqual(await back.json(), { number: n, backlog: false });
    assert.ok(!w.item(n).labels.includes('backlog'), 'the backlog label is gone');
    const bad = await send('POST', `/api/issues/demo/${n}/backlog`, { backlog: 'yes' });
    assert.equal(bad.status, 400);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('GET /api/stats?days=7 counts a finished run\'s pull request and its cost from the run log', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    const used = (usd) => ({ result: { num_turns: 1, total_cost_usd: usd, usage: { input_tokens: 1, output_tokens: 1 } } });
    w.script(n, [{ ...gate(90), ...used(0.25) }, { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), ...used(1.5) }, { ...clean, ...used(0.5) }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(settled(w, n, 'agent:done'), 20000, 'agent:done');
    const { link, cookie } = await enter(f);
    const res = await fetch(new URL('/api/stats?days=7', link), { headers: { cookie } });
    assert.equal(res.status, 200, await res.clone().text());
    const { days, totals } = await res.json();
    assert.equal(days, 7);
    assert.equal(totals.pullRequests, 1);
    assert.equal(totals.costUsd, 2.25);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('PATCH /api/settings with pollSec changes how often the running loop polls, and DELETE /api/settings/pollSec puts the file\'s value back', async () => {
  const w = await world({ settings: { webPort: 0, pollSec: 0.2 } });
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const { send } = await enter(f);
    // When the next poll line lands.
    const nextPoll = async () => { const seen = polls(f); await w.until(() => polls(f) > seen, 20000, 'the next poll'); return Date.now(); };
    const patched = await send('PATCH', '/api/settings', { pollSec: 2 });
    assert.equal(patched.status, 200, await patched.clone().text());
    assert.equal((await patched.json()).settings.find((s) => s.key === 'pollSec').value, 2);
    await nextPoll(); // ends the 0.2 s wait that began before the change
    const from = await nextPoll();
    assert.ok(await nextPoll() - from >= 1800, 'the loop waits 2 s between polls');

    const reset = await send('DELETE', '/api/settings/pollSec');
    assert.equal(reset.status, 200, await reset.clone().text());
    assert.deepEqual((await reset.json()).settings.find((s) => s.key === 'pollSec'), { key: 'pollSec', value: 0.2, source: 'target', editable: true, applies: 'now', fileValue: 0.2 });
    await nextPoll(); // ends the 2 s wait that began before the reset
    const again = await nextPoll();
    assert.ok(await nextPoll() - again < 1800, 'the loop waits 0.2 s between polls again');
    assert.match(f.output(), /cockpit: set pollSec to 2/);
    assert.match(f.output(), /cockpit: reset pollSec to 0\.2/);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('a client on /api/events sees the run running, then ended, in that order', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue();
    w.script(n, [gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), clean]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const { link, cookie } = await enter(f);
    const stream = await fetch(new URL('/api/events', link), { headers: { cookie } });
    assert.equal(stream.status, 200);
    /** @type {string[]} */
    const got = [];
    const reading = collect(stream, got);
    w.label(n, 'agent:implement'); // after the client is on, so it sees the run from its start
    const statuses = () => got.map((d) => JSON.parse(d).runs.find((r) => r.issue === n)?.status);
    const ended = (s) => s === 'done' || s === 'parked';
    await w.until(() => statuses().some(ended), 20000, 'a state with the run ended');
    const seen = statuses();
    const running = seen.indexOf('running');
    assert.ok(running >= 0, `a state shows the run running: ${JSON.stringify(seen)}`);
    assert.ok(running < seen.findIndex(ended), `running comes before the end: ${JSON.stringify(seen)}`);
    await w.until(settled(w, n, 'agent:done'), 20000, 'agent:done');
    f.signal('SIGINT'); await f.exited;
    await reading;
  } finally { w.close(); }
});

/** A web/ folder in `dir` whose dist/index.html is older than a file in src/. */
function staleWeb(dir) {
  const web = join(dir, 'web');
  mkdirSync(join(web, 'dist'), { recursive: true }); mkdirSync(join(web, 'src', 'parts'), { recursive: true });
  writeFileSync(join(web, 'index.html'), '<div id="root"></div>\n');
  writeFileSync(join(web, 'src', 'parts', 'a.tsx'), 'export const a = 1;\n');
  writeFileSync(join(web, 'dist', 'index.html'), '<p>old</p>\n');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(join(web, 'dist', 'index.html'), old, old);
  utimesSync(join(web, 'index.html'), old, old);
  return web;
}

const STALE = /warning: the cockpit page is older than web\/src: run npm --prefix web run build/;

test('with webPort set, a cockpit page built before its source is a warning at start', async () => {
  const w = await world({ settings: { webPort: 0 } });
  process.env.FACTORY_WEB_DIR = staleWeb(w.dir);
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    assert.match(f.output(), STALE);
    f.signal('SIGINT'); await f.exited;
  } finally { delete process.env.FACTORY_WEB_DIR; w.close(); }
});

test('without webPort an old cockpit page build is no warning', async () => {
  const w = await world();
  process.env.FACTORY_WEB_DIR = staleWeb(w.dir);
  try {
    const f = w.start();
    await w.until(() => /factory started/.test(f.output()) && /eligible/.test(f.output()), 20000, 'the first poll');
    assert.doesNotMatch(f.output(), STALE);
    f.signal('SIGINT'); await f.exited;
  } finally { delete process.env.FACTORY_WEB_DIR; w.close(); }
});

/** A web/ folder in `dir` whose dist/index.html is newer than all its files but `newer`, a path under web/ written after it. */
function webWithNewer(dir, newer) {
  const web = join(dir, 'web');
  for (const rel of ['index.html', 'src/parts/a.tsx', 'public/icon.svg', 'vite.config.ts', 'package.json', 'dist/index.html']) {
    mkdirSync(join(web, rel, '..'), { recursive: true });
    writeFileSync(join(web, rel), 'x\n');
    const t = new Date(Date.now() - (rel.startsWith('dist/') ? 1_800_000 : 3_600_000));
    utimesSync(join(web, rel), t, t);
  }
  mkdirSync(join(web, newer, '..'), { recursive: true });
  writeFileSync(join(web, newer), 'x\n');
  return web;
}

test('a test file under web/src newer than the cockpit page build is no warning', async () => {
  const w = await world({ settings: { webPort: 0 } });
  process.env.FACTORY_WEB_DIR = webWithNewer(w.dir, 'src/parts/a.test.ts');
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    assert.doesNotMatch(f.output(), STALE);
    f.signal('SIGINT'); await f.exited;
  } finally { delete process.env.FACTORY_WEB_DIR; w.close(); }
});

test('a file in web/public, web/vite.config.ts or web/package.json newer than the cockpit page build is a warning', async () => {
  for (const newer of ['public/icon.svg', 'vite.config.ts', 'package.json']) {
    const w = await world({ settings: { webPort: 0 } });
    process.env.FACTORY_WEB_DIR = webWithNewer(w.dir, newer);
    try {
      const f = w.start();
      await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
      assert.match(f.output(), STALE, newer);
      f.signal('SIGINT'); await f.exited;
    } finally { delete process.env.FACTORY_WEB_DIR; w.close(); }
  }
});

const aliveProcess = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

test('POST /api/factory/stop once lets the running session finish, starts no other run, and the factory exits, as Ctrl-C does', async () => {
  const w = await world({ settings: { webPort: 0, maxParallel: 1 } });
  try {
    const a = w.issue({ labels: ['agent:implement'] }), b = w.issue({ labels: ['agent:implement'] });
    for (const n of [a, b]) w.script(n, [gate(90), { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), delayMs: 3000 }, clean]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(() => w.claudeCalls().some((c) => c.session === 'implement'), 20000, 'an implement session');
    const { send } = await enter(f);
    const res = await send('POST', '/api/factory/stop', {});
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await res.json(), { step: 'finish' });
    assert.equal(await f.exited, 0, f.output());
    const first = w.claudeCalls()[0].issue;
    assert.ok(w.item(first).labels.includes('agent:done'), JSON.stringify(w.item(first).labels));
    assert.deepEqual([...new Set(w.claudeCalls().map((c) => c.issue))], [first], 'no other run started');
    assert.match(f.output(), /cockpit: stop the factory/);
    assert.match(f.output(), /finishing 1 running/);
    assert.match(f.output(), /stopped/);
  } finally { w.close(); }
});

test('POST /api/factory/stop twice kills the running session and the factory exits, as a second Ctrl-C does', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), { session: 'implement', placeholders: true, hang: true, output: ok('x') }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(() => w.claudeCalls().some((c) => c.session === 'implement'), 20000, 'the implement session');
    const { send } = await enter(f);
    assert.deepEqual(await (await send('POST', '/api/factory/stop', {})).json(), { step: 'finish' });
    const second = await send('POST', '/api/factory/stop', {});
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { step: 'kill' });
    assert.equal(await f.exited, 130, f.output());
    const hung = w.claudeCalls().find((c) => c.session === 'implement');
    await w.until(() => !aliveProcess(hung.pid), 5000, 'the agent to die');
    assert.ok(w.item(n).labels.includes('agent:in-progress'), 'kept for the next start');
    assert.match(f.output(), /killing running agents/);
  } finally { w.close(); }
});

test('after one Ctrl-C, POST /api/factory/stop is the second step: it kills at once', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), { session: 'implement', placeholders: true, hang: true, output: ok('x') }]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(() => w.claudeCalls().some((c) => c.session === 'implement'), 20000, 'the implement session');
    const { send } = await enter(f);
    f.signal('SIGINT');
    await w.until(() => f.output().includes('Ctrl-C again'), 5000, 'the first Ctrl-C');
    assert.deepEqual(await (await send('POST', '/api/factory/stop', {})).json(), { step: 'kill' });
    assert.equal(await f.exited, 130, f.output());
  } finally { w.close(); }
});

test('POST /api/factory/stop with another Origin is refused and the factory keeps running', async () => {
  const w = await world({ settings: { webPort: 0, pollSec: 0.2 } });
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const { link, cookie, send } = await enter(f);
    const res = await fetch(new URL('/api/factory/stop', link), {
      method: 'POST', body: '{}', headers: { cookie, origin: 'http://evil.example', 'content-type': 'application/json' },
    });
    assert.equal(res.status, 403, await res.clone().text());
    const seen = polls(f);
    await w.until(() => polls(f) >= seen + 2, 20000, 'more polls');
    assert.doesNotMatch(f.output(), /cockpit: stop the factory|finishing|stopping/);
    const ok = await send('POST', '/api/factory/stop', {});
    assert.equal(ok.status, 200, await ok.clone().text());
    assert.deepEqual(await ok.json(), { step: 'finish' });
    assert.equal(await f.exited, 0, f.output());
  } finally { w.close(); }
});

test('POST /api/factory/stop with no run going: the last state on the event stream has phase stopped', async () => {
  const w = await world({ settings: { webPort: 0 } });
  try {
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(() => polls(f) >= 1, 20000, 'the first poll');
    const { link, cookie, send } = await enter(f);
    const stream = await fetch(new URL('/api/events', link), { headers: { cookie } });
    assert.equal(stream.status, 200);
    /** @type {string[]} */
    const got = [];
    const reading = collect(stream, got);
    await w.until(() => got.length > 0, 5000, 'the first state');
    assert.deepEqual(await (await send('POST', '/api/factory/stop', {})).json(), { step: 'finish' });
    assert.equal(await f.exited, 0, f.output());
    await reading;
    assert.equal(JSON.parse(got[got.length - 1]).phase, 'stopped', got.map((d) => JSON.parse(d).phase).join(' '));
  } finally { w.close(); }
});

test("with webToken 'file' and no terminal, the output holds no token, and the bookmark outlives a restart", async () => {
  const home = tempDir('factory-home-');
  const port = await new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = /** @type {import("node:net").AddressInfo} */ (s.address()).port; s.close(() => done(p)); }); });
  const w = await world({ settings: { webPort: port, webToken: 'file' }, home });
  try {
    const shown = `cockpit: http://127.0.0.1:${port}/ (the link: npm run cockpit-link -- demo)`;
    const f = w.start();
    await w.until(() => f.output().includes(shown), 20000, 'the cockpit line');
    assert.doesNotMatch(f.output(), /[0-9a-f]{64}/, 'no token in the output');
    const file = join(home, '.config', 'issue-to-pr-factory', 'cockpit', `token-${port}`);
    if (POSIX_MODES) assert.equal(statSync(file).mode & 0o777, 0o600);
    const token = readFileSync(file, 'utf8').trim();
    const hello = await fetch(`http://127.0.0.1:${port}/?t=${token}`, { redirect: 'manual' });
    assert.equal(hello.status, 302);
    assert.match(String(hello.headers.get('set-cookie')), /; Max-Age=34560000$/);
    const cookie = String(hello.headers.get('set-cookie')).split(';')[0];
    f.signal('SIGINT');
    await f.exited;
    const again = w.start();
    await w.until(() => again.output().includes(shown), 20000, 'the cockpit line after the restart');
    const api = () => fetch(`http://127.0.0.1:${port}/api/settings`, { headers: { cookie } });
    assert.equal((await api()).status, 200, 'the cookie of the first start still logs in');
    rmSync(file);
    assert.equal((await api()).status, 401, 'a removed token file logs the browser out (the control)');
  } finally { w.close(); }
});
