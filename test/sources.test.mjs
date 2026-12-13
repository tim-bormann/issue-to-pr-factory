// Private sources (ADR 0012): the list's checks, the mirrors and the way setup reaches them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../lib/exec.mjs';
import { privateSourcesRefusal, mirrorOf, mirrorAccess, syncMirrors } from '../lib/sources.mjs';
import { runSetup } from '../lib/checks.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { config } from '../config.mjs';
import { tempDir } from './fakes/tmp.mjs';

const URL_A = 'https://github.com/org/lib-a';

test('privateSources must be a list of { url, via } with a known way and one mirror name each', () => {
  assert.equal(privateSourcesRefusal([]), null);
  assert.equal(privateSourcesRefusal([{ url: URL_A, via: 'mirror' }, { url: 'git@github.com:org/lib-b.git', via: 'mirror' }]), null);
  assert.match(String(privateSourcesRefusal({ url: URL_A })), /must be a list of \{ url, via \}/);
  assert.match(String(privateSourcesRefusal([null])), /each entry needs a url, not null/);
  assert.match(String(privateSourcesRefusal([{ via: 'mirror' }])), /each entry needs a url/);
  assert.match(String(privateSourcesRefusal([{ url: '/', via: 'mirror' }])), /each entry needs a url/);
  assert.match(String(privateSourcesRefusal([{ url: URL_A, via: 'token' }])), /lib-a has via "token"; the ways are mirror/);
  assert.match(String(privateSourcesRefusal([{ url: URL_A, via: 'mirror' }, { url: 'https://github.com/other/lib-a.git', via: 'mirror' }])),
    /https:\/\/github\.com\/org\/lib-a and https:\/\/github\.com\/other\/lib-a\.git would share the mirror lib-a\.git/);
});

test("a source's mirror is named after its URL's last part, in the run folder's sources", () => {
  assert.equal(mirrorOf('/r', URL_A), '/r/sources/lib-a.git');
  assert.equal(mirrorOf('/r', `${URL_A}.git/`), '/r/sources/lib-a.git');
  assert.equal(mirrorOf('/r', 'git@github.com:org/lib-b.git'), '/r/sources/lib-b.git');
});

test('setup reads each mirror and git rewrites both URL forms to it, after the GIT_CONFIG_* the target sets', () => {
  assert.deepEqual(mirrorAccess({ runDir: '/r' }, {}), { read: [], env: {} });
  const cfg = { runDir: '/r', privateSources: [{ url: `${URL_A}.git`, via: /** @type {const} */ ('mirror') }] };
  assert.deepEqual(mirrorAccess(cfg, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'x.y', GIT_CONFIG_VALUE_0: 'z' }), {
    read: ['/r/sources/lib-a.git'],
    env: {
      GIT_CONFIG_KEY_1: 'url.file:///r/sources/lib-a.git.insteadOf', GIT_CONFIG_VALUE_1: URL_A,
      GIT_CONFIG_KEY_2: 'url.file:///r/sources/lib-a.git.insteadOf', GIT_CONFIG_VALUE_2: `${URL_A}.git`,
      GIT_CONFIG_COUNT: '3',
    },
  });
  assert.equal(mirrorAccess(cfg, {}).env.GIT_CONFIG_KEY_0, 'url.file:///r/sources/lib-a.git.insteadOf');
});

test('a new source is cloned as a mirror, a known one fetched, and a failed fetch names its source', async () => {
  const runDir = tempDir('sources-');
  const cfg = { runDir, privateSources: [{ url: URL_A, via: /** @type {const} */ ('mirror') }] };
  /** @type {string[][]} */
  const calls = [];
  const ok = async (/** @type {string[]} */ args) => { calls.push(args); return { code: 0, stdout: '', stderr: '' }; };
  assert.deepEqual(await syncMirrors(cfg, { git: ok }), { ok: true, failed: null, output: '' });
  assert.deepEqual(calls, [['clone', '-q', '--mirror', URL_A, join(runDir, 'sources', 'lib-a.git')]]);
  mkdirSync(join(runDir, 'sources', 'lib-a.git')); // the fake clone made nothing: a mirror as a real one leaves it
  writeFileSync(join(runDir, 'sources', 'lib-a.git', 'HEAD'), 'ref: refs/heads/main\n');
  await syncMirrors(cfg, { git: ok });
  assert.deepEqual(calls[1], ['-C', join(runDir, 'sources', 'lib-a.git'), 'remote', 'update', '--prune']);
  const no = async () => ({ code: 128, stdout: '', stderr: "fatal: could not read Username for 'https://github.com'\n" });
  assert.deepEqual(await syncMirrors(cfg, { git: no }), { ok: false, failed: `fetching the private source ${URL_A}`, output: "fatal: could not read Username for 'https://github.com'" });
  assert.deepEqual(await syncMirrors({ runDir }, { git: no }), { ok: true, failed: null, output: '' }, 'no sources, no fetch');
});

test('a source that cannot be fetched stops setup before its first step', async () => {
  const dir = tempDir('sources-');
  const steps = [];
  const confined = async (/** @type {string} */ cmd) => { steps.push(cmd); return { code: 0, stdout: '', stderr: '', stopped: false, timedOut: false }; };
  const sync = async () => ({ ok: false, failed: `fetching the private source ${URL_A}`, output: 'denied' });
  const cfg = { ...config, runDir: dir, setup: [['true', []]], privateSources: [{ url: URL_A, via: /** @type {const} */ ('mirror') }] };
  assert.deepEqual(await runSetup(dir, cfg, 4201, undefined, { confined, sync }), { ok: false, failed: `fetching the private source ${URL_A}`, output: 'denied' });
  assert.deepEqual(steps, []);
});

test('the settings files may list privateSources; a list that cannot be used stops the factory, naming the target', async () => {
  const r = tempDir('sources-settings-');
  mkdirSync(join(r, 'targets'));
  writeFileSync(join(r, 'local.mjs'), "export default { owner: 'alex' };\n");
  const target = (/** @type {unknown} */ s) => `export default ${JSON.stringify({ repo: 'a/b', baseBranch: 'main', privateSources: s })};\n`;
  writeFileSync(join(r, 'targets', 'one.mjs'), target([{ url: URL_A, via: 'mirror' }]));
  assert.deepEqual((await loadSettings('one', { factoryRoot: r })).privateSources, [{ url: URL_A, via: 'mirror' }]);
  writeFileSync(join(r, 'targets', 'two.mjs'), target([{ url: URL_A, via: 'ftp' }]));
  await assert.rejects(loadSettings('two', { factoryRoot: r }), /target two: privateSources: https:\/\/github\.com\/org\/lib-a has via "ftp"/);
});

const bwrapWorks = (await run('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'])).code === 0;
const real = { skip: bwrapWorks ? false : 'bwrap probe failed on this machine' };

// A repository only the factory can read: under /tmp, which setup sees empty.
async function privateRepo() {
  const work = tempDir('sources-private-');
  const id = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
  const sh = async (/** @type {string[]} */ args) => {
    const r = await run('git', args);
    assert.equal(r.code, 0, r.stderr);
  };
  await sh(['init', '-q', '-b', 'main', join(work, 'src')]);
  writeFileSync(join(work, 'src', 'README'), 'one\n');
  await sh(['-C', join(work, 'src'), 'add', 'README']);
  await sh(['-C', join(work, 'src'), ...id, 'commit', '-q', '-m', 'one']);
  await sh(['clone', '-q', '--bare', join(work, 'src'), join(work, 'lib.git')]);
  return { url: `file://${join(work, 'lib.git')}`, src: join(work, 'src'), id, sh };
}

test('setup takes a private source through its mirror, and without the entry cannot reach it', real, async () => {
  const { url, src, id, sh } = await privateRepo();
  const setup = [['git', ['clone', '-q', url, 'got']]];
  const base = { ...config, setup };
  const withoutEntry = tempDir('sources-wt-');
  const control = await runSetup(withoutEntry, { ...base, runDir: tempDir('sources-run-') }, 4201);
  assert.equal(control.ok, false, 'setup reached a repository under /tmp without a mirror');

  const dir = tempDir('sources-wt-');
  const runDir = tempDir('sources-run-');
  const cfg = { ...base, runDir, privateSources: [{ url, via: /** @type {const} */ ('mirror') }] };
  const r = await runSetup(dir, cfg, 4201);
  assert.equal(r.ok, true, r.output);
  assert.ok(existsSync(join(dir, 'got', 'README')));

  // The next setup fetches what the source gained since.
  writeFileSync(join(src, 'NEWS'), 'two\n');
  await sh(['-C', src, 'add', 'NEWS']);
  await sh(['-C', src, ...id, 'commit', '-q', '-m', 'two']);
  await sh(['-C', src, 'push', '-q', url.slice('file://'.length), 'main']);
  const again = tempDir('sources-wt-');
  assert.equal((await runSetup(again, cfg, 4201)).ok, true);
  assert.ok(existsSync(join(again, 'got', 'NEWS')), 'the mirror was not brought up to date');
});
