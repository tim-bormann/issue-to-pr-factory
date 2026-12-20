// Private sources (ADR 0013): the list's checks, the mirrors, the token, and the way setup reaches them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../lib/exec.mjs';
import { privateSourcesRefusal, mirrorOf, sourceAccess, syncMirrors, checkToken, TOKEN_VAR, waysRefusal, unknownWays, wayOf, sourceLines } from '../lib/sources.mjs';
import { runChecks, runSetup } from '../lib/checks.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { config } from '../config.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { pathWith } from './fakes/path.mjs';
import { BWRAP_ONLY, WINDOWS } from './fakes/platform.mjs';

const URL_A = 'https://github.com/org/lib-a';
const URL_B = 'https://github.com/org/lib-b';
const mirror = /** @type {const} */ ('mirror');
const token = /** @type {const} */ ('token');
const HELPER = `!f() { test "$1" = get && echo username=x-access-token && echo "password=$${TOKEN_VAR}"; }; f`;

test('privateSources must be a list of { url, via } with a known way and one mirror name each', () => {
  assert.equal(privateSourcesRefusal([]), null);
  assert.equal(privateSourcesRefusal([{ url: URL_A, via: 'mirror' }, { url: 'git@github.com:org/lib-b.git', via: 'mirror' }]), null);
  assert.match(String(privateSourcesRefusal({ url: URL_A })), /must be a list of \{ url, via \}/);
  assert.match(String(privateSourcesRefusal([null])), /each entry needs a url, not null/);
  assert.match(String(privateSourcesRefusal([{ via: 'mirror' }])), /each entry needs a url/);
  assert.match(String(privateSourcesRefusal([{ url: '/', via: 'mirror' }])), /each entry needs a url/);
  assert.match(String(privateSourcesRefusal([{ url: URL_A, via: 'ftp' }])), /lib-a has via "ftp"; the ways are mirror, token/);
  assert.match(String(privateSourcesRefusal([{ url: URL_A, via: 'mirror' }, { url: 'https://github.com/other/lib-a.git', via: 'mirror' }])),
    /https:\/\/github\.com\/org\/lib-a and https:\/\/github\.com\/other\/lib-a\.git would share the mirror lib-a\.git/);
});

test('a token source needs an https URL and setupTokenFile', () => {
  assert.equal(privateSourcesRefusal([{ url: URL_A, via: 'token' }], { setupTokenFile: '~/t' }), null);
  assert.match(String(privateSourcesRefusal([{ url: URL_A, via: 'token' }])), /lib-a has via token, which needs setupTokenFile in local\.mjs/);
  assert.match(String(privateSourcesRefusal([{ url: 'git@github.com:org/lib-a.git', via: 'token' }], { setupTokenFile: '~/t' })), /has via token, which needs an https URL/);
  assert.match(String(privateSourcesRefusal([{ url: 'https://github.com', via: 'token' }], { setupTokenFile: '~/t' })), /needs an https URL/);
});

// The mirror paths as this system writes them; git takes file://<path> with either slash on Windows.
const LIB_A = join('/r', 'sources', 'lib-a.git'), LIB_B = join('/r', 'sources', 'lib-b.git');
test("a source's mirror is named after its URL's last part, in the run folder's sources", () => {
  assert.equal(mirrorOf('/r', URL_A), LIB_A);
  assert.equal(mirrorOf('/r', `${URL_A}.git/`), LIB_A);
  assert.equal(mirrorOf('/r', 'git@github.com:org/lib-b.git'), LIB_B);
});

test('setup reads each mirror and git rewrites both URL forms to it, after the GIT_CONFIG_* the target sets', () => {
  assert.deepEqual(sourceAccess({ runDir: '/r' }, {}), { read: [], env: {} });
  const cfg = { runDir: '/r', privateSources: [{ url: `${URL_A}.git`, via: mirror }] };
  assert.deepEqual(sourceAccess(cfg, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'x.y', GIT_CONFIG_VALUE_0: 'z' }), {
    read: [LIB_A],
    env: {
      GIT_CONFIG_KEY_1: `url.file://${LIB_A}.insteadOf`, GIT_CONFIG_VALUE_1: URL_A,
      GIT_CONFIG_KEY_2: `url.file://${LIB_A}.insteadOf`, GIT_CONFIG_VALUE_2: `${URL_A}.git`,
      GIT_CONFIG_COUNT: '3',
    },
  });
  assert.equal(sourceAccess(cfg, {}).env.GIT_CONFIG_KEY_0, `url.file://${LIB_A}.insteadOf`);
});

test('a token source gives setup the token, and a helper for its URLs only, beside the mirrors', () => {
  const cfg = { runDir: '/r', privateSources: [{ url: URL_A, via: mirror }, { url: URL_B, via: token }] };
  const { read, env } = sourceAccess(cfg, {}, 't0k');
  assert.deepEqual(read, [LIB_A]);
  const pairs = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
  assert.deepEqual(pairs, [
    [`url.file://${LIB_A}.insteadOf`, URL_A], [`url.file://${LIB_A}.insteadOf`, `${URL_A}.git`],
    ['credential.https://github.com.useHttpPath', 'true'],
    [`credential.${URL_B}.helper`, ''], [`credential.${URL_B}.helper`, HELPER],
    [`credential.${URL_B}.git.helper`, ''], [`credential.${URL_B}.git.helper`, HELPER],
  ]);
  assert.equal(env[TOKEN_VAR], 't0k');
  assert.deepEqual(sourceAccess({ privateSources: [{ url: URL_B, via: token }] }, {}, null), { read: [], env: {} }, 'no token, nothing for its sources');
});

test('a new source is cloned as a mirror, a known one fetched, and a failed fetch names its source', async () => {
  const runDir = tempDir('sources-');
  const cfg = { runDir, privateSources: [{ url: URL_A, via: mirror }] };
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

test('the token is read from setupTokenFile and must read each token source, your own helpers cleared', async () => {
  const home = tempDir('sources-home-');
  const cfg = { setupTokenFile: '~/token', privateSources: [{ url: URL_A, via: mirror }, { url: URL_B, via: token }] };
  const never = async () => { throw new Error('no git without a token source'); };
  assert.deepEqual(await checkToken({ privateSources: [{ url: URL_A, via: mirror }] }, { git: never, home }), { ok: true, token: null });
  assert.deepEqual(await checkToken(cfg, { git: never, home }),
    { ok: false, failed: `reading the token for the private source ${URL_B}`, output: `${join(home, 'token')} is missing or empty: put the token there (setupTokenFile in local.mjs)` });
  writeFileSync(join(home, 'token'), '  \n');
  assert.equal((await checkToken(cfg, { git: never, home })).ok, false, 'an empty file is no token');
  writeFileSync(join(home, 'token'), 't0k\n');
  /** @type {{ args: string[], env?: Record<string, string> }[]} */
  const calls = [];
  const ok = async (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env) => { calls.push({ args, env }); return { code: 0, stdout: '', stderr: '' }; };
  assert.deepEqual(await checkToken(cfg, { git: ok, home }), { ok: true, token: 't0k' });
  assert.deepEqual(calls[0].args, ['ls-remote', '--heads', URL_B]);
  const env = /** @type {Record<string, string>} */ (calls[0].env);
  assert.equal(env[TOKEN_VAR], 't0k');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.deepEqual([env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_VALUE_0], ['credential.helper', '']);
  assert.equal(env.GIT_CONFIG_COUNT, '6');
  const no = async () => ({ code: 128, stdout: '', stderr: 'remote: Repository not found.\n' });
  assert.deepEqual(await checkToken(cfg, { git: no, home }),
    { ok: false, failed: `reading the private source ${URL_B} with the token in ${join(home, 'token')}`, output: 'remote: Repository not found.' });
});

test('a source that cannot be fetched, or a token that cannot read one, stops setup before its first step', async () => {
  const dir = tempDir('sources-');
  const steps = [];
  const confined = async (/** @type {string} */ cmd) => { steps.push(cmd); return { code: 0, stdout: '', stderr: '', stopped: false, timedOut: false }; };
  const cfg = { ...config, runDir: dir, setup: [['true', []]], privateSources: [{ url: URL_A, via: mirror }] };
  const synced = async () => ({ ok: true, failed: null, output: '' });
  const sync = async () => ({ ok: false, failed: `fetching the private source ${URL_A}`, output: 'denied' });
  assert.deepEqual(await runSetup(dir, cfg, 4201, undefined, { confined, sync }), { ok: false, failed: `fetching the private source ${URL_A}`, output: 'denied' });
  const tokenCheck = async () => /** @type {const} */ ({ ok: false, failed: `reading the private source ${URL_B} with the token in /t`, output: 'not found' });
  assert.deepEqual(await runSetup(dir, cfg, 4201, undefined, { confined, sync: synced, tokenCheck }), { ok: false, failed: `reading the private source ${URL_B} with the token in /t`, output: 'not found' });
  assert.deepEqual(steps, []);
});

test('the settings files may list privateSources; a list that cannot be used stops the factory, naming the target', async () => {
  const r = tempDir('sources-settings-');
  mkdirSync(join(r, 'targets'));
  writeFileSync(join(r, 'local.mjs'), "export default { owner: 'alex' };\n");
  const target = (/** @type {Record<string, unknown>} */ fields) => `export default ${JSON.stringify({ repo: 'a/b', baseBranch: 'main', ...fields })};\n`;
  writeFileSync(join(r, 'targets', 'one.mjs'), target({ privateSources: [{ url: URL_A, via: 'mirror' }] }));
  assert.deepEqual((await loadSettings('one', { factoryRoot: r })).privateSources, [{ url: URL_A, via: 'mirror' }]);
  writeFileSync(join(r, 'targets', 'two.mjs'), target({ privateSources: [{ url: URL_A, via: 'ftp' }] }));
  await assert.rejects(loadSettings('two', { factoryRoot: r }), /target two: privateSources: https:\/\/github\.com\/org\/lib-a has via "ftp"/);
  writeFileSync(join(r, 'targets', 'three.mjs'), target({ privateSources: [{ url: URL_B, via: 'token' }] }));
  await assert.rejects(loadSettings('three', { factoryRoot: r }), /target three: .*needs setupTokenFile in local\.mjs/);
  // A factory of its own: a module once imported is not read again, so local.mjs cannot change in place.
  const withToken = tempDir('sources-settings-');
  mkdirSync(join(withToken, 'targets'));
  writeFileSync(join(withToken, 'local.mjs'), "export default { owner: 'alex', setupTokenFile: '~/token' };\n");
  writeFileSync(join(withToken, 'targets', 'three.mjs'), target({ privateSources: [{ url: URL_B, via: 'token' }] }));
  assert.equal((await loadSettings('three', { factoryRoot: withToken })).setupTokenFile, '~/token');
});

test('an agent session never sees the setup token', async () => {
  const { runAgent } = await import('../lib/agent.mjs');
  const bin = tempDir('token-claude-'), dump = join(bin, 'env.json');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env));
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: {} }) + '\\n');
`, { mode: 0o755 });
  writeFileSync(join(bin, 'token'), 't0k\n');
  const saved = process.env.PATH;
  process.env.PATH = pathWith(bin, saved);
  try {
    const cfg = { ...config, setupTokenFile: join(bin, 'token'), privateSources: [{ url: URL_B, via: token }] };
    await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg, port: 4201 });
    const env = JSON.parse(readFileSync(dump, 'utf8'));
    assert.equal(env[TOKEN_VAR], undefined);
    assert.ok(!Object.values(env).some((v) => String(v).includes('t0k')), 'the token is in the session environment');
  } finally { process.env.PATH = saved; }
});

// Both tests check what bwrap hides from setup: /tmp, and the home folder with its git config and credential helpers.
// On Windows setup runs unconfined, with what the factory's own account has (ADR 0014).
const bwrapWorks = !WINDOWS && (await run('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'])).code === 0;
const real = { skip: BWRAP_ONLY || (bwrapWorks ? false : 'bwrap probe failed on this machine') };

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
  const cfg = { ...base, runDir, privateSources: [{ url, via: mirror }] };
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

test("setup's git gets the token for a token source and for no other repository; checks never see it", real, async () => {
  const dir = tempDir('sources-wt-');
  const cfg = { ...config, runDir: tempDir('sources-run-'), privateSources: [{ url: URL_B, via: token }], setupTokenFile: '/unused' };
  const fill = (/** @type {string} */ path) => `printf 'protocol=https\\nhost=github.com\\npath=${path}\\n\\n' | GIT_TERMINAL_PROMPT=0 git credential fill`;
  const probe = [
    `test "$${TOKEN_VAR}" = t0k`,
    `${fill('org/lib-b')} | grep -qx password=t0k`,
    `${fill('org/lib-b.git')} | grep -qx password=t0k`,
    `! ${fill('org/other')} 2>/dev/null | grep -q password=`,
  ].join(' && ');
  const tokenCheck = async () => /** @type {const} */ ({ ok: true, token: 't0k' });
  const r = await runSetup(dir, { ...cfg, setup: [['sh', ['-c', probe]]] }, 4201, undefined, { tokenCheck });
  assert.equal(r.ok, true, r.output);
  const checks = await runChecks(dir, { ...cfg, checks: [['sh', ['-c', `test -z "$${TOKEN_VAR}" && test -z "$GIT_CONFIG_COUNT"`]]] }, 4201);
  assert.equal(checks.ok, true, checks.output);
});

test("the page's way for a source goes over the files', and setup's access follows it", () => {
  const cfg = { runDir: '/r', setupTokenFile: '~/t', privateSources: [{ url: URL_A, via: mirror }], privateSourceWays: { [URL_A]: 'token' } };
  assert.equal(wayOf(cfg, cfg.privateSources[0]), 'token');
  assert.equal(wayOf({ privateSources: cfg.privateSources }, cfg.privateSources[0]), 'mirror');
  const { read, env } = sourceAccess(cfg, {}, 't0k');
  assert.deepEqual(read, [], 'no mirror for a source the page switched to token');
  assert.equal(env[TOKEN_VAR], 't0k');
  assert.deepEqual(sourceLines(cfg), [`setup takes ${URL_A} by token (chosen on the cockpit page)`]);
  assert.deepEqual(sourceLines({}), []);
});

test("the page's ways must be usable for the target's sources; another target's URL is not this one's to judge", () => {
  const list = [{ url: URL_A, via: mirror }];
  assert.equal(waysRefusal({ privateSources: list }), null);
  assert.equal(waysRefusal({ privateSources: list, setupTokenFile: '~/t', privateSourceWays: { [URL_A]: 'token' } }), null);
  assert.equal(waysRefusal({ privateSources: list, privateSourceWays: { [URL_B]: 'token' } }), null);
  assert.match(String(waysRefusal({ privateSources: list, privateSourceWays: { [URL_A]: 'token' } })), /^privateSourceWays: privateSources: .*needs setupTokenFile/);
  assert.equal(waysRefusal({}), null);
});

test("unknownWays names the page's ways for URLs no target lists, and nothing when each is some target's", () => {
  const a = { privateSources: [{ url: URL_A, via: mirror }] }, b = { privateSources: [{ url: URL_B, via: mirror }] };
  assert.equal(unknownWays({ [URL_A]: 'token', [URL_B]: 'mirror' }, [a, b]), null);
  assert.equal(unknownWays(undefined, [a]), null);
  assert.equal(unknownWays({ [URL_B]: 'mirror' }, [a, {}]), `privateSourceWays: ${URL_B} is in no target's privateSources`);
  assert.equal(unknownWays({ x: 'mirror', y: 'token' }, [{ privateSources: /** @type {any} */ ('broken') }]), "privateSourceWays: x, y are in no target's privateSources");
});
