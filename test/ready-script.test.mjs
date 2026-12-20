import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runReady } from '../ready.mjs';
import { tempDir } from './fakes/tmp.mjs';

const script = fileURLToPath(new URL('../ready.mjs', import.meta.url));

function root(targets) {
  const r = tempDir('factory-ready-');
  mkdirSync(join(r, 'targets'));
  for (const [name, repo] of Object.entries(targets))
    writeFileSync(join(r, 'targets', `${name}.mjs`), `export default ${JSON.stringify({ repo, owner: 'me', baseBranch: 'main' })};\n`);
  return r;
}
const open = (number, o = {}) => ({ number, title: `Issue ${number}`, url: `u${number}`, body: '', labels: [], blockedBy: [],
  subIssues: { total: 0, completed: 0 }, pullRequests: [], priority: null, effort: null, assignees: ['me'], ...o });
const fakeGh = (byRepo) => ({
  listOpenIssues: async (cfg) => {
    if (!byRepo[cfg.repo]) throw new Error('gh cannot reach the repo');
    return byRepo[cfg.repo];
  },
});
const remote = (url) => async () => url;

test('every target: its ready issues, and the skipped ones with why', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const gh = fakeGh({ 'me/one': [open(1), open(2, { labels: ['agent:done'] }), open(3, { body: '## Depends on\n- #1\n' })], 'me/two': [] });
  const { ok, report } = await runReady([], { factoryRoot: r, gh, remote: remote('') });
  assert.equal(ok, true);
  assert.deepEqual(report, [
    { target: 'one', repo: 'me/one', ready: [{ number: 1, title: 'Issue 1', url: 'u1', priority: null, effort: null }],
      skipped: [{ number: 2, title: 'Issue 2', url: 'u2', priority: null, effort: null, reason: 'has agent:done' },
        { number: 3, title: 'Issue 3', url: 'u3', priority: null, effort: null, reason: 'waits for #1' }] },
    { target: 'two', repo: 'me/two', ready: [], skipped: [] },
  ]);
});

test('ready issues come by priority, then effort, with both shown; skipped ones show them too', async () => {
  const r = root({ one: 'me/one' });
  const gh = fakeGh({ 'me/one': [open(1), open(2, { priority: 'Low', effort: 'Low' }), open(3, { priority: 'High', effort: 'High' }),
    open(4, { priority: 'High', effort: 'Low' }), open(5, { priority: 'Urgent', labels: ['agent:done'] })] });
  const { report: [one] } = await runReady([], { factoryRoot: r, gh, remote: remote('') });
  assert.deepEqual(one.ready.map((i) => [i.number, i.priority, i.effort]), [[4, 'High', 'Low'], [3, 'High', 'High'], [2, 'Low', 'Low'], [1, null, null]]);
  assert.deepEqual(one.skipped, [{ number: 5, title: 'Issue 5', url: 'u5', priority: 'Urgent', effort: null, reason: 'has agent:done' }]);
});

test('an issue assigned to another bot, or to nobody, is skipped with why', async () => {
  const r = root({ one: 'me/one' });
  const gh = fakeGh({ 'me/one': [open(1, { assignees: ['tim-factory', 'me'] }), open(2, { assignees: ['tim-factory'] }), open(3, { assignees: [] })] });
  const { report: [one] } = await runReady([], { factoryRoot: r, gh, remote: remote('') });
  assert.deepEqual(one.ready.map((i) => i.number), [1]);
  assert.deepEqual(one.skipped.map((i) => [i.number, i.reason]), [[2, 'not assigned to me'], [3, 'not assigned to me']]);
});

test('one target failing still reports the others', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const { ok, report } = await runReady([], { factoryRoot: r, gh: fakeGh({ 'me/two': [open(4)] }), remote: remote('') });
  assert.equal(ok, false);
  assert.deepEqual(report[0], { target: 'one', error: 'gh cannot reach the repo' });
  assert.equal(report[1].ready[0].number, 4);
});

test('a named target reports only that one', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const { report } = await runReady(['two'], { factoryRoot: r, gh: fakeGh({ 'me/two': [] }), remote: remote('') });
  assert.deepEqual(report.map((t) => t.target), ['two']);
});

test('a target file that cannot be loaded is reported as that target\'s error; the others still report', async () => {
  const r = root({ one: 'me/one' });
  writeFileSync(join(r, 'targets', 'broken.mjs'), 'export default { repo: "x/y" };\n');
  const { ok, report } = await runReady([], { factoryRoot: r, gh: fakeGh({ 'me/one': [] }), remote: remote('') });
  assert.equal(ok, false);
  assert.deepEqual(report, [{ target: 'broken', error: 'target broken: repo and baseBranch are required' }, { target: 'one', repo: 'me/one', ready: [], skipped: [] }]);
});

test('--current picks the target of the folder\'s remote, whatever its case', async () => {
  const r = root({ one: 'me/one', two: 'me/two' });
  const { report } = await runReady(['--current'], { factoryRoot: r, gh: fakeGh({ 'me/two': [] }), remote: remote('git@github.com:Me/Two.git') });
  assert.deepEqual(report.map((t) => t.target), ['two']);
});

test('--current outside a target stops and says so', async () => {
  const r = root({ one: 'me/one' });
  await assert.rejects(runReady(['--current'], { factoryRoot: r, gh: fakeGh({}), remote: remote('https://github.com/me/other.git') }),
    /this folder is not a target: https:\/\/github.com\/me\/other.git/);
});

test('run as a script with an unknown target, it fails and says why', () => {
  const r = spawnSync(process.execPath, [script, 'no-such-target'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ready cannot run: unknown target "no-such-target"/);
});
