// One npm start serves every target (ADR 0012): shared limits, paused targets, and an error that stops only its target.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { targetsWorld } from './targets.mjs';
import { gate, clean, implement, polls } from './steps.mjs';

const LINK = /cockpit: (http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]{64})/;
const work = (a) => [gate(90), implement({ 'src/a.js': `export const a = ${a};\n` }, 'Change a'), clean];
// An implement session that plants git config in its clone and hangs: the target's next poll fails on it.
const planted = [gate(90), { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), gitConfig: { 'credential.helper': '!true' }, hang: true }];
const lines = (f) => f.output().split('\n').map((l) => l.replace(/^\d\d:\d\d:\d\d +/, ''));
const startLine = (f) => lines(f).find((l) => l.includes('factory started'));
const stop = async (f) => { f.signal('SIGINT'); return f.exited; };

/** Logs in to the cockpit: `get` reads a JSON route, `state` the live state. */
async function cockpitOf(f) {
  const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
  const login = await fetch(link, { redirect: 'manual' });
  const headers = { cookie: /** @type {string} */ (login.headers.get('set-cookie')).split(';')[0] };
  const at = (path) => new URL(path, link);
  return {
    get: async (path) => (await fetch(at(path), { headers })).json(),
    state: async () => {
      const res = await fetch(at('/api/events'), { headers });
      let text = '';
      for await (const chunk of /** @type {any} */ (res.body)) {
        text += Buffer.from(chunk).toString();
        const m = /event: state\ndata: (.*)\n\n/.exec(text);
        if (m) return JSON.parse(m[1]); // leaving the loop closes the stream
      }
    },
  };
}

test('one bare start runs #1 in each target, one at a time with maxParallel 1, in turns, and the cockpit shows both', async () => {
  const w = await targetsWorld(['api', 'web'], { local: { maxParallel: 1, webPort: 0 } });
  try {
    const { api, web } = w.targets;
    for (const t of [api, web]) { assert.equal(t.issue(work(2)), 1); assert.equal(t.issue(work(3)), 2); }
    const f = w.serve();
    // Four runs one after the other: on Windows each takes about 30 seconds under a full suite's load.
    await w.until(() => [api, web].every((t) => t.has(1, 'agent:done') && t.has(2, 'agent:done')), 300_000, 'all four issues done');
    await w.until(() => f.output().split('✔ implement done').length === 5, 10000, 'the done lines');
    assert.match(startLine(f), /factory started for dennis-brutski\/api \(api\), dennis-brutski\/web \(web\) at \S+ — polling every 1s, up to 1 at a time$/);
    // One run at a time over both targets, and the targets in turns.
    const order = lines(f).map((l) => /^(\S+) #(\d) +│ (▶|✔) implement (?:started|done)/.exec(l)).filter(Boolean).map((m) => `${m[3]} ${m[1]} ${m[2]}`);
    assert.deepEqual(order, ['api 1', 'web 1', 'api 2', 'web 2'].flatMap((r) => [`▶ ${r}`, `✔ ${r}`]));
    const c = await cockpitOf(f);
    const s = await c.state();
    assert.equal(s.repo, '2 repos');
    assert.deepEqual(s.runs.filter((r) => r.issue === 1).map((r) => [r.target, r.repo, r.status]).sort(), [['api', 'dennis-brutski/api', 'done'], ['web', 'dennis-brutski/web', 'done']]);
    const { runs } = await c.get('/api/history');
    assert.deepEqual([...new Set(runs.map((r) => `${r.target} ${r.issue}`))].sort(), ['api 1', 'api 2', 'web 1', 'web 2']);
    assert.equal(await stop(f), 0);
    for (const t of [api, web]) assert.ok(!existsSync(join(t.runDir, 'factory.lock')), `${t.name}'s lock is free`);
  } finally { w.close(); }
});

test('a paused target is not served by a bare start, and is served when named', async () => {
  const w = await targetsWorld(['api', 'web'], { local: { targets: { web: { paused: true } } } });
  try {
    const { api, web } = w.targets;
    api.issue(work(2)); web.issue(work(2));
    let f = w.serve();
    await w.until(() => api.has(1, 'agent:done'), 30000, "api's pull request");
    assert.match(startLine(f), /for dennis-brutski\/api \(api\) at .*; paused: web$/);
    assert.equal(await stop(f), 0);
    assert.ok(web.has(1, 'agent:implement') && web.calls().length === 0, 'the paused target ran nothing');
    f = w.serve(['web']);
    await w.until(() => web.has(1, 'agent:done'), 30000, "web's pull request");
    assert.match(startLine(f), /for dennis-brutski\/web \(web\) at /);
    assert.doesNotMatch(startLine(f), /paused/);
    assert.equal(await stop(f), 0);
  } finally { w.close(); }
});

test('a target whose clone fails is left out with its error, the other runs', async () => {
  const w = await targetsWorld(['api', 'web'], { local: { webPort: 0 }, targets: { web: { remoteUrl: '/nowhere/web.git' } } });
  try {
    const { api, web } = w.targets;
    api.issue(work(2)); web.issue(work(2));
    const f = w.serve();
    await w.until(() => api.has(1, 'agent:done'), 30000, "api's pull request");
    const said = lines(f).filter((l) => l.includes('target web left out until the next start, api goes on: '));
    assert.equal(said.length, 1, f.output());
    assert.match(said[0], /^⚠ warning: .*nowhere/);
    assert.match(startLine(f), /for dennis-brutski\/api \(api\) at /);
    assert.match((await (await cockpitOf(f)).state()).warnings.join('\n'), /target web left out until the next start, api goes on: /);
    assert.equal(web.calls().length, 0);
    assert.equal(await stop(f), 0);
  } finally { w.close(); }
});

test('a target whose settings are wrong is left out; when no target starts the factory exits 1', async () => {
  const w = await targetsWorld(['api', 'web'], { targets: { web: { baseBranch: '' } } });
  try {
    let f = w.serve();
    await w.until(() => polls(f) >= 1, 10000, 'a poll');
    assert.match(f.output(), /target web left out until the next start, api goes on: target web: repo and baseBranch are required/);
    assert.equal(await stop(f), 0);
    const missing = `export default ${JSON.stringify({ repo: 'dennis-brutski/api', baseBranch: 'nope', remoteUrl: w.origin, runDir: join(w.dir, 'other') })};\n`;
    writeFileSync(join(w.settingsDir, 'targets', 'api.mjs'), missing);
    f = w.serve();
    assert.equal(await f.exited, 1);
    assert.match(f.output(), /factory cannot run: no target could start: web: target web: .*; api: base branch "nope" not found/);
    assert.doesNotMatch(f.output(), /factory started|goes on/);
  } finally { w.close(); }
});

test("one target's poll fails: its issue is parked with the error, the other's goes on to the end and is polled on", async () => {
  const w = await targetsWorld(['api', 'web'], { local: { webPort: 0 } });
  try {
    const { api, web } = w.targets;
    web.issue(planted);
    const [g, build, review] = work(2);
    api.issue([g, { ...build, delayMs: 6000 }, review]); // still at work when web halts
    const f = w.serve();
    await w.until(() => /target web halted/.test(f.output()), 30000, 'the halt');
    assert.ok(!api.has(1, 'agent:done'), 'api was still running');
    await w.until(() => web.has(1, 'agent:needs-human') && !web.has(1, 'agent:in-progress'), 20000, "web's park");
    assert.match(web.item(1).comments.at(-1).body, /The factory hit an error: .*credential\.helper/s);
    await w.until(() => api.has(1, 'agent:done'), 30000, "api's pull request");
    assert.match(f.output(), /⚠ warning: target web halted until the next start, api goes on: the clone's git config .* was changed/);
    assert.equal(f.output().split('target web halted').length, 2, 'said once');
    assert.match((await (await cockpitOf(f)).state()).warnings.join('\n'), /target web halted until the next start, api goes on: /);
    // The halted target starts nothing more; the other still does.
    const left = web.issue(work(3)), next = api.issue(work(3));
    await w.until(() => api.has(next, 'agent:done'), 30000, "api's second pull request");
    assert.ok(web.has(left, 'agent:implement') && !web.has(left, 'agent:in-progress'));
    assert.equal(web.calls().filter((c) => Number(c.issue) === left).length, 0);
    assert.equal(await stop(f), 0);
  } finally { w.close(); }
});

test('when the last target halts the factory exits 1, with every issue parked', async () => {
  const w = await targetsWorld(['api', 'web']);
  try {
    const { api, web } = w.targets;
    api.issue(planted); web.issue(planted);
    const f = w.serve();
    assert.equal(await f.exited, 1);
    assert.match(f.output(), /factory cannot run: every target halted: api: the clone's git config .*; web: the clone's git config /);
    for (const t of [api, web]) {
      assert.ok(t.has(1, 'agent:needs-human') && !t.has(1, 'agent:in-progress'), t.name);
      assert.ok(!existsSync(join(t.runDir, 'factory.lock')), `${t.name}'s lock is free`);
    }
  } finally { w.close(); }
});

test('a factory-wide key in a target file stops a start with several targets, before any gh call', async () => {
  const w = await targetsWorld(['api', 'web'], { targets: { web: { maxParallel: 4 } } });
  try {
    const f = w.serve(['api', 'web']);
    assert.equal(await f.exited, 1);
    assert.match(f.output(), /factory cannot run: targets\/web\.mjs sets maxParallel, /);
    assert.deepEqual(w.state().calls, []);
  } finally { w.close(); }
});

test('a target another factory serves stops the start; different targets run side by side, the second on a free port', async () => {
  const taken = createServer();
  await new Promise((ok) => taken.listen(0, '127.0.0.1', () => ok(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (taken.address());
  await new Promise((ok) => taken.close(ok));
  const w = await targetsWorld(['api', 'cli', 'web'], { local: { webPort: port } });
  try {
    const first = w.serve(['web']);
    await w.until(() => LINK.test(first.output()) && polls(first) >= 1, 20000, 'the first factory');
    const all = w.serve();
    assert.equal(await all.exited, 1);
    assert.match(all.output(), /already running \(pid \d+\)\..*target-web[\\/]run[\\/]factory\.lock/);
    assert.ok(!existsSync(join(w.targets.api.runDir, 'factory.lock')));
    const second = w.serve(['api', 'cli']);
    await w.until(() => LINK.test(second.output()) && polls(second) >= 1, 20000, 'the second factory');
    assert.match(second.output(), new RegExp(`warning: cockpit port ${port} is in use: it runs on a free port instead`));
    assert.deepEqual(await Promise.all([stop(first), stop(second)]), [0, 0]);
  } finally { w.close(); }
});

test('GET /api/targets tells the served, left-out, halted and paused targets apart, and the live state names the served ones', async () => {
  const w = await targetsWorld(['api', 'web', 'cli', 'docs'], { local: { webPort: 0, targets: { cli: { paused: true } } }, targets: { docs: { remoteUrl: '/nowhere/docs.git' } } });
  try {
    const { api, web } = w.targets;
    api.issue(work(2)); web.issue(planted);
    const f = w.serve();
    const c = await (async () => { await w.until(() => LINK.test(f.output()), 10000, 'the link'); return cockpitOf(f); })();
    await w.until(() => f.output().includes('target web halted'), 60000, 'web halted');
    const { targets } = await c.get('/api/targets');
    assert.deepEqual(targets.map((t) => [t.target, t.repo, t.baseBranch, t.state]),
      [['api', 'dennis-brutski/api', 'master', 'running'], ['docs', 'dennis-brutski/docs', 'master', 'left out'],
        ['web', 'dennis-brutski/web', 'master', 'halted'], ['cli', 'dennis-brutski/cli', 'master', 'paused']]);
    assert.match(targets[2].error, /git config/);
    assert.match(targets[1].error, /nowhere/);
    assert.deepEqual((await c.state()).targets, [{ target: 'api', repo: 'dennis-brutski/api' }, { target: 'docs', repo: 'dennis-brutski/docs' }, { target: 'web', repo: 'dennis-brutski/web' }]);
    await stop(f);
  } finally { w.close(); }
});
