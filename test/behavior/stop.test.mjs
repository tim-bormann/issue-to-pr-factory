// Ctrl-C stops the factory promptly, even in the middle of a poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './world.mjs';
import { gate, clean, implement, factoryComments, settled } from './steps.mjs';

test('Ctrl-C during a poll stops at once, without waiting out pollSec', async () => {
  // A busy machine may take a while to stop, so the check allows 2 minutes; waiting out pollSec would take 10 minutes.
  const w = await world({ settings: { pollSec: 600 } });
  try {
    w.slowLists(1000); // the first poll's list call is still running when Ctrl-C comes
    const f = w.start();
    await w.until(() => f.output().includes('factory started'), 20000, 'the start');
    const sent = Date.now();
    f.signal('SIGINT');
    const code = await Promise.race([f.exited, new Promise((r) => setTimeout(() => r('still running'), 120_000).unref())]);
    assert.equal(code, 0, f.output());
    assert.ok(Date.now() - sent < 120_000);
    assert.match(f.output(), /stopped/);
  } finally { w.close(); }
});

test('Ctrl-C during a poll starts no run', async () => {
  const w = await world({ settings: { pollSec: 600 } });
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    w.script(n, [gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), clean]);
    w.slowLists(1000); // the first poll's list calls are still running when Ctrl-C comes
    const f = w.start();
    await w.until(() => f.output().includes('factory started'), 20000, 'the start');
    f.signal('SIGINT');
    assert.equal(await f.exited, 0, f.output());
    assert.doesNotMatch(f.output(), /implement started/);
    assert.deepEqual(w.claudeCalls(), []);
    assert.ok(!w.item(n).labels.includes('agent:in-progress'));
  } finally { w.close(); }
});

test('when the poll sees planted git config first, the run still parks with a comment, and nothing goes on once the lock is free', async () => {
  const w = await world();
  try {
    const n = w.issue({ labels: ['agent:implement'] });
    // The implement session plants config in the clone and then hangs, so the poll's check sees the config before the run can.
    w.script(n, [gate(90), { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), gitConfig: { 'credential.helper': '!true' }, hang: true }]);
    const f = w.start();
    // The hanging session would end by itself 60 seconds after it started, and it starts after the factory does: an exit
    // within 55 seconds of the start is one that did not wait for it, however slow the start (Windows starts programs slowly).
    const code = await Promise.race([f.exited, new Promise((r) => setTimeout(() => r('still running'), 55_000).unref())]);
    assert.equal(code, 1, f.output());
    assert.match(f.output(), /clone's git config .* was changed/);
    assert.ok(!existsSync(join(w.runDir, 'factory.lock')), 'the lock is free');
    // The run parked before the factory exited: needs-human, and a comment naming the planted key.
    assert.ok(settled(w, n, 'agent:needs-human')(), JSON.stringify(w.item(n).labels));
    assert.match(factoryComments(w, n).at(-1).body, /credential\.helper/);
    // Nothing of the run goes on: it says nothing more on GitHub.
    const calls = w.state().calls.length;
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(w.state().calls.length, calls);
  } finally { w.close(); }
});
