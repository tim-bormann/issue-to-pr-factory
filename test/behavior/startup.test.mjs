// What the factory checks before its first poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { world } from './world.mjs';
import { polls } from './steps.mjs';
import { config } from '../../config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const version = () => { try { return execFileSync('git', ['-C', ROOT, 'describe', '--tags', '--always', '--dirty'], { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('the start line names the factory version', async () => {
  const w = await world();
  try {
    const f = w.start();
    await w.until(() => polls(f) >= 1, 10000, 'a poll');
    assert.match(f.output(), new RegExp(`\\(demo\\) at ${escapeRe(version())} — polling`));
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('startup creates missing labels, the backlog label too, and warns about drift', async () => {
  const w = await world({ labels: false, settings: { testDirs: ['test/', 'spec/'] } });
  try {
    const f = w.start();
    await w.until(() => polls(f) >= 1, 10000, 'a poll');
    assert.match(f.output(), /warning: `spec\/` is in targets\/demo\.mjs but not on master/);
    assert.doesNotMatch(f.output(), /warning: `test\/`/);
    const all = [...Object.values(config.triggers), ...Object.values(config.states), 'backlog'];
    assert.deepEqual([...w.state().repoLabels].sort(), all.sort());
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('startup does not warn about a configured path the base branch ignores', async () => {
  const w = await world({ settings: { protectedDirs: ['node_modules/', 'spec/'] } });
  try {
    const f = w.start();
    await w.until(() => polls(f) >= 1, 10000, 'a poll');
    assert.match(f.output(), /warning: `spec\/` is in targets\/demo\.mjs but not on master/);
    assert.doesNotMatch(f.output(), /warning: `node_modules\/`/);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('startup warns when setup runs with the full network, and not with setupHosts', async () => {
  for (const { settings, warns } of [{ settings: {}, warns: true }, { settings: { setupHosts: ['registry.npmjs.org'] }, warns: false }]) {
    const w = await world({ settings });
    try {
      const f = w.start();
      await w.until(() => polls(f) >= 1, 10000, 'a poll');
      assert.equal(/warning: setup runs with the full network/.test(f.output()), warns, JSON.stringify(settings));
      f.signal('SIGINT'); await f.exited;
    } finally { w.close(); }
  }
});

test('a missing base branch stops the factory', async () => {
  const w = await world({ settings: { baseBranch: 'nope' } });
  try {
    const f = w.start();
    await w.until(() => f.proc.exitCode !== null, 15000, 'the factory to exit');
    assert.equal(await f.exited, 1);
    assert.match(f.output(), /base branch "nope" not found on dennis-brutski\/demo/);
  } finally { w.close(); }
});

test('without an owner the factory does not start', async () => {
  const w = await world({ settings: { owner: null } });
  try {
    const f = w.start();
    await w.until(() => f.proc.exitCode !== null, 15000, 'the factory to exit');
    assert.equal(await f.exited, 1);
    assert.match(f.output(), /factory cannot run: owner is not set: put your GitHub login in local\.mjs/);
    assert.deepEqual(w.state().calls, []); // stopped before any gh call
  } finally { w.close(); }
});

test('startup warns when setup gets a token for a private source, and not without one', async () => {
  const withToken = { privateSources: [{ url: 'https://github.com/o/lib', via: 'token' }], setupTokenFile: '/nonexistent' };
  for (const { settings, warns } of [{ settings: withToken, warns: true }, { settings: {}, warns: false }]) {
    const w = await world({ settings });
    try {
      const f = w.start();
      await w.until(() => polls(f) >= 1, 10000, 'a poll');
      assert.equal(/warning: setup gets the token in setupTokenFile for https:\/\/github\.com\/o\/lib/.test(f.output()), warns, JSON.stringify(settings));
      f.signal('SIGINT'); await f.exited;
    } finally { w.close(); }
  }
});
