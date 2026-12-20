import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, utimesSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../../lib/exec.mjs';
import { runAgent } from '../../lib/agent.mjs';
import { config } from '../../config.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { world, originsBuilt, FAKES_BIN, FAKE_BWRAP_BIN, UNTIL_FLOOR_MS } from './world.mjs';
import { tempDir } from '../fakes/tmp.mjs';
import { gate, settled, implement } from './steps.mjs';
import { pathWith } from '../fakes/path.mjs';

const ok = (summary) => ({ status: 'complete', summary, detail: '' });
const schema = { type: 'object' };

async function scratchRepo() {
  const dir = tempDir('fake-claude-');
  await run('git', ['init', '-q', '-b', 'master', dir]);
  await run('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const side = tempDir('fake-claude-files-'), script = join(side, 'script.json'), log = join(side, 'log.jsonl');
  return { dir, script, log };
}
function useFakeClaude({ script, log }, steps) {
  writeFileSync(script, JSON.stringify(steps));
  writeFileSync(log, '');
  process.env.FAKE_CLAUDE_SCRIPT = script;
  process.env.FAKE_CLAUDE_LOG = log;
  if (!process.env.PATH.startsWith(FAKES_BIN)) process.env.PATH = pathWith(FAKES_BIN);
}
const cfg = { ...config, maxTurns: 1, sessionTimeoutMin: 1 };
// Sessions get no ambient environment, so the fake's script and log go in like a target's env.
const fakeEnv = () => ({ FAKE_CLAUDE_SCRIPT: process.env.FAKE_CLAUDE_SCRIPT, FAKE_CLAUDE_LOG: process.env.FAKE_CLAUDE_LOG });

test('the fake claude follows its script and logs the call', async () => {
  const r0 = await scratchRepo();
  useFakeClaude(r0, { 3: [{ session: 'implement', write: { 'x.txt': 'x' }, commit: 'Add x', output: ok('s') }] });
  const r = await runAgent({ cwd: r0.dir, prompt: '# Implement issue #3\n\nDo it.', schema, cfg, env: fakeEnv() });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.output.status, 'complete');
  assert.equal((await run('git', ['-C', r0.dir, 'log', '-1', '--format=%s'])).stdout.trim(), 'Add x');
  const calls = readFileSync(r0.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => [c.issue, c.session]), [[3, 'implement']]);
});
test('a session out of script order fails', async () => {
  const r0 = await scratchRepo();
  useFakeClaude(r0, { 3: [{ session: 'implement', output: ok('s') }] });
  const r = await runAgent({ cwd: r0.dir, prompt: '# Can issue #3 be built as written?', schema, cfg, env: fakeEnv() });
  assert.equal(r.ok, false);
  assert.match(r.reason, /expected implement/);
});
test('the factory starts in a world and reports 0 eligible', async () => {
  const w = await world();
  try {
    const f = w.start();
    await w.until(() => f.output().includes('0 eligible'), 20000, '0 eligible');
    f.signal('SIGINT');
    assert.equal(await f.exited, 0);
    assert.match(f.output(), /stopped/);
  } finally { w.close(); }
});

test("the factory reads local.web.json from the world's own empty folder, so the developer's page settings never reach a test", async () => {
  const w = await world();
  try {
    assert.deepEqual(readdirSync(w.pageDir), []);
    writeFileSync(join(w.pageDir, 'local.web.json'), '{"pollSec": 3');
    const f = w.start();
    assert.equal(await f.exited, 1);
    assert.match(f.output(), /factory cannot run: local\.web\.json is not valid JSON/);
  } finally { w.close(); }
});
test('the stand-in bwrap runs the command in --chdir with only the --setenv variables', async () => {
  const bwrap = join(FAKE_BWRAP_BIN, 'bwrap'), dir = tempDir('fake-bwrap-');
  process.env.FACTORY_SENTINEL_SECRET = 'leak';
  try {
    const r = await run(bwrap, ['--ro-bind', '/', '/', '--clearenv', '--setenv', 'A', 'x', '--setenv', 'PATH', process.env.PATH,
      // As echo "$A $(pwd) $FACTORY_SENTINEL_SECRET", in node, which every system has.
      '--chdir', dir, '--', process.execPath, '-e', "console.log([process.env.A, process.cwd(), process.env.FACTORY_SENTINEL_SECRET ?? ''].join(' '))"]);
    assert.equal(r.stdout, `x ${dir} \n`);
  } finally { delete process.env.FACTORY_SENTINEL_SECRET; }
  assert.equal((await run(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'])).code, 0, 'passes the sandbox probe');
  assert.equal((await run(bwrap, ['--', process.execPath, '-e', 'process.exit(3)'])).code, 3, 'keeps the exit code'); // no PATH here
});

test('worlds with the same seed build one origin and each get their own copy of it', async () => {
  const seed = { 'a.txt': 'shared\n' }, built = originsBuilt();
  const w1 = await world({ seed }), w2 = await world({ seed });
  try {
    assert.equal(originsBuilt(), built + 1);
    const git = (w, ...args) => execFileSync('git', ['--git-dir', w.origin, ...args], { encoding: 'utf8' }).trim();
    assert.equal(git(w2, 'show', 'master:a.txt'), 'shared');
    assert.equal(git(w1, 'rev-parse', 'master'), git(w2, 'rev-parse', 'master'));
    git(w1, 'update-ref', 'refs/heads/only-in-1', 'master');
    assert.notEqual(w1.branch('only-in-1'), null);
    assert.equal(w2.branch('only-in-1'), null, 'the copies do not share refs');
    execFileSync('git', ['-C', join(w2.dir, 'seed'), 'push', '-q', 'origin', 'master:from-seed-2']);
    assert.notEqual(w2.branch('from-seed-2'), null, "a push from a world's seed lands in its own origin");
    assert.equal(w1.branch('from-seed-2'), null);
    const w3 = await world({ seed: { 'a.txt': 'other\n' } });
    try {
      assert.equal(originsBuilt(), built + 2, 'another seed builds its own origin');
      assert.equal(git(w3, 'show', 'master:a.txt'), 'other');
    } finally { w3.close(); }
  } finally { w1.close(); w2.close(); }
});

test('until waits past a short per-call wait: on a busy machine every wait holds for at least 2 minutes', async () => {
  const w = await world();
  try {
    const ready = Date.now() + 500;
    await w.until(() => Date.now() > ready, 100, 'a slow condition');
    assert.equal(UNTIL_FLOOR_MS, 120_000);
  } finally { w.close(); }
});

test("a world's GitHub already has the factory's labels, so a start makes none; labels: false starts without them", async () => {
  const all = [...Object.values(config.triggers), ...Object.values(config.states), 'backlog'].sort();
  const w = await world(), bare = await world({ labels: false });
  try {
    assert.deepEqual([...w.state().repoLabels].sort(), all);
    assert.equal(bare.state().repoLabels, undefined);
  } finally { w.close(); bare.close(); }
});

// A fake killed by the factory (a second Ctrl-C, a gh timeout) leaves its lock behind; the next start clears it.
const deadPid = () => execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
const locksOf = (w) => [join(w.dir, 'gh.json.lock'), join(w.dir, 'claude-script.json.lock')];

test('start removes the gh state and script locks whose holder has exited', async () => {
  const w = await world();
  try {
    for (const lock of locksOf(w)) writeFileSync(lock, deadPid());
    const f = w.start();
    for (const lock of locksOf(w)) assert.equal(existsSync(lock), false, `${lock} is cleared before the factory starts`);
    f.signal('SIGKILL');
    await f.exited;
  } finally { w.close(); }
});

test('start removes an empty lock older than 2 s', async () => {
  const w = await world();
  try {
    const old = new Date(Date.now() - 3000);
    for (const lock of locksOf(w)) { writeFileSync(lock, ''); utimesSync(lock, old, old); }
    const f = w.start();
    for (const lock of locksOf(w)) assert.equal(existsSync(lock), false, `${lock} is cleared before the factory starts`);
    f.signal('SIGKILL');
    await f.exited;
  } finally { w.close(); }
});

test('start keeps a lock whose holder is alive, and a fresh empty one', async () => {
  const w = await world();
  try {
    const [ghLock, scriptLock] = locksOf(w);
    writeFileSync(ghLock, String(process.pid));
    writeFileSync(scriptLock, '');
    const f = w.start();
    assert.equal(readFileSync(ghLock, 'utf8'), String(process.pid));
    assert.equal(existsSync(scriptLock), true);
    f.signal('SIGKILL');
    await f.exited;
  } finally { w.close(); }
});

test('start clears no lock while a factory of the world is running', async () => {
  const w = await world();
  try {
    const f1 = w.start();
    const lock = locksOf(w)[1];
    writeFileSync(lock, deadPid());
    const f2 = w.start();
    assert.equal(existsSync(lock), true, 'a running factory may own what looks stale');
    f1.signal('SIGKILL'); f2.signal('SIGKILL');
    await Promise.all([f1.exited, f2.exited]);
  } finally { w.close(); }
});

test('until fails at once with the exit code when no factory is running any more', async () => {
  const w = await world({ settings: { baseBranch: 'missing' } });
  try {
    const f = w.start();
    assert.equal(await f.exited, 1);
    const t0 = Date.now();
    await assert.rejects(w.until(() => false, 1000, 'never'), { message: /^never: no factory is running \(it exited with 1\)\n--- factory output ---\n/ });
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  } finally { w.close(); }
});

// The time limit and t.after keep this test from hanging where the exit limit is missing (a run on the base):
// the timeout cancels the test, and t.after still stops the factory, which would otherwise keep the file running.
test('awaiting a factory that keeps polling fails after the exit limit with its output, and stops it', { timeout: 60_000 }, async (t) => {
  const w = await world({ exitLimitMs: 3000 });
  t.after(() => w.close());
  const f = w.start();
  await w.until(() => f.output().includes('0 eligible'), 20000, '0 eligible');
  const t0 = Date.now();
  await assert.rejects(async () => { await f.exited; }, { message: /^the factory did not exit within 3 s\n--- factory output ---\n[\s\S]*0 eligible/ });
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  await w.until(() => f.proc.exitCode !== null || f.proc.signalCode !== null, 5000, 'the factory to be stopped');
  // Windows has no signals: taskkill /F ends the tree with exit code 1 (lib/exec.mjs killGroup).
  if (process.platform === 'win32') assert.deepEqual([f.proc.exitCode, f.proc.signalCode], [1, null]);
  else assert.equal(f.proc.signalCode, 'SIGKILL');
});

test('a factory nobody awaits outlives the exit limit without an unhandled rejection', async () => {
  const w = await world({ exitLimitMs: 500 });
  const rejections = [];
  const onRejection = (e) => rejections.push(e);
  process.on('unhandledRejection', onRejection);
  try {
    const f = w.start();
    await w.until(() => f.output().includes('0 eligible'), 20000, '0 eligible');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(f.proc.exitCode, null, 'still running');
    f.signal('SIGINT');
    // Reading exited starts the limit; on a busy machine stopping can take longer than 0.5 s.
    await w.until(() => f.proc.exitCode !== null, 10000, 'the factory to exit');
    assert.equal(await f.exited, 0);
    assert.deepEqual(rejections, []);
  } finally { process.off('unhandledRejection', onRejection); w.close(); }
});

test('until still resolves a true condition after the factory exited', async () => {
  const w = await world({ settings: { baseBranch: 'missing' } });
  try {
    await w.start().exited;
    await w.until(() => true, 1000, 'always');
  } finally { w.close(); }
});

test('until in a world where no factory started waits for a condition that turns true later', async () => {
  const w = await world();
  try {
    const ready = Date.now() + 300;
    await w.until(() => Date.now() > ready, 100, 'a later condition');
  } finally { w.close(); }
});

test('until still waits a short settle time after the factory exited, for a condition that turns true then', async () => {
  const w = await world({ settings: { baseBranch: 'missing' } });
  try {
    await w.start().exited;
    const ready = Date.now() + 300; // like an agent the exited factory killed, which dies a moment later
    await w.until(() => Date.now() > ready, 1000, 'a condition just after the exit');
  } finally { w.close(); }
});

test('until fails within seconds, quoting the park line, when the run parks and the condition stays false', async () => {
  const w = await world();
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(5, ['What exactly?'])]);
    const t0 = Date.now();
    w.start();
    await assert.rejects(w.until(() => false, 1000, 'never'), { message: /^never: the run parked: .*#1 .*parked: .*\n--- factory output ---\n/ });
    assert.ok(Date.now() - t0 < 60_000, `took ${Date.now() - t0} ms`);
  } finally { w.close(); }
});

test('until still resolves when the condition is the park itself', async () => {
  const w = await world();
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(5, ['What exactly?'])]);
    w.start();
    await w.until(settled(w, n, 'agent:needs-human'), 20000, 'the park');
    assert.ok(w.item(n).comments.some((c) => c.body.includes('What exactly?')), 'the comment that follows the park line has landed');
  } finally { w.close(); }
});

test('agent text in a done line that quotes "parked: " does not stop until', async () => {
  const w = await world();
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    const review = { session: 'review', output: { verdict: 'clean', findings: [] }, testConcerns: ['test/a.test.js: a test that was parked: here'] };
    w.script(n, [gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), review]);
    const f = w.start();
    let seenAt = 0; // the done line lands during this until, and the condition holds well after the settle time
    const later = () => { if (!seenAt && / was parked: /.test(f.output())) seenAt = Date.now(); return seenAt > 0 && Date.now() - seenAt > 3000; };
    await w.until(later, 20000, 'a while after the done line');
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('a park from before the call does not stop a later until', async () => {
  const w = await world();
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(5, ['What exactly?'])]);
    const f = w.start();
    await w.until(() => / parked: /.test(f.output()), 20000, 'the park line');
    const ready = Date.now() + 3000; // longer than the settle time after a park
    await w.until(() => Date.now() > ready, 1000, 'a condition after the park');
  } finally { w.close(); }
});

test('a park line printed after a wait for its label returned does not stop a later until', async () => {
  const w = await world();
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(5, ['What exactly?'])]);
    w.start();
    // The factory labels before it prints the park line: the next until may start before that line lands.
    await w.until(() => w.item(n).labels.includes('agent:needs-human'), 20000, 'the park label');
    const ready = Date.now() + 3000; // longer than the settle time after a park
    await w.until(() => Date.now() > ready, 1000, 'a condition after the park');
  } finally { w.close(); }
});
test('w.script waits for the script lock and keeps the steps of both writers', async () => {
  const w = await world();
  try {
    const script = join(w.dir, 'claude-script.json');
    // Another writer, as the fake claude: it takes the lock, reads, and writes its step only later.
    const lockUrl = new URL('./fakes/lock.mjs', import.meta.url).href;
    const other = spawn(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync, writeFileSync, rmSync } from 'node:fs';
      import { acquireLock } from ${JSON.stringify(lockUrl)};
      const file = process.argv[1], lock = file + '.lock';
      acquireLock(lock);
      const s = JSON.parse(readFileSync(file, 'utf8'));
      process.stdout.write('locked\\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      s[1] = [...(s[1] ?? []), { session: 'gate' }];
      writeFileSync(file, JSON.stringify(s));
      rmSync(lock);
    `, script], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise((resolve) => other.on('exit', resolve));
    await new Promise((resolve) => other.stdout.on('data', (d) => { if (String(d).includes('locked')) resolve(undefined); }));
    w.script(1, [{ session: 'implement' }]);
    assert.equal(await exited, 0);
    assert.deepEqual(JSON.parse(readFileSync(script, 'utf8'))[1].map((s) => s.session), ['gate', 'implement']);
    assert.equal(existsSync(`${script}.lock`), false);
  } finally { w.close(); }
});
