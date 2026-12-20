// The cockpit's lasting token (ADR 0011): kept per port in an owner-only file, read again when it changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tokenSource, tokenFile, readToken, writeToken, LASTING_SEC } from '../lib/cockpit-token.mjs';
import { gate } from '../lib/web-auth.mjs';
import { cockpitLink } from '../cockpit-link.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { POSIX_MODES } from './fakes/platform.mjs';

const SELF = 'http://127.0.0.1:4711';
const login = (token) => /** @type {any} */ (gate({ method: 'GET', url: `/?t=${token}` }, { token, self: SELF, maxAgeSec: LASTING_SEC }));
const visit = (cookie, token) => gate({ method: 'GET', url: '/', cookie }, { token, self: SELF }).status;

test("with 'file', two starts give the same token, kept readable by the owner only", () => {
  const dir = join(tempDir('cockpit-token-'), 'cockpit');
  const first = tokenSource({ mode: 'file', dir, port: 4711 })();
  const second = tokenSource({ mode: 'file', dir, port: 4711 })();
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(second, first);
  if (POSIX_MODES) assert.equal(statSync(tokenFile(dir, 4711)).mode & 0o777, 0o600);
  if (POSIX_MODES) assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.notEqual(tokenSource({ mode: 'file', dir, port: 4712 })(), first, 'each port its own token');
});

test('the lasting cookie has Max-Age of 400 days; without it the cookie ends with the browser session', () => {
  assert.equal(LASTING_SEC, 34560000);
  assert.match(login('a'.repeat(64)).setCookie, /; Max-Age=34560000$/);
  const session = /** @type {any} */ (gate({ method: 'GET', url: `/?t=${'a'.repeat(64)}` }, { token: 'a'.repeat(64), self: SELF }));
  assert.doesNotMatch(session.setCookie, /Max-Age/);
});

test('a removed token file gives a new token at the next request, and the old cookie is refused (the control)', () => {
  const dir = tempDir('cockpit-token-');
  const token = tokenSource({ mode: 'file', dir, port: 4711 });
  const old = token();
  const cookie = /** @type {string} */ (login(old).setCookie).split(';')[0];
  assert.equal(visit(cookie, token()), 200, 'the cookie works while the file stays');
  rmSync(tokenFile(dir, 4711));
  const now = token();
  assert.notEqual(now, old);
  assert.equal(visit(cookie, now), 401);
  assert.ok(existsSync(tokenFile(dir, 4711)), 'the new token is kept');
});

test('a token written by another process (cockpit-link --new) is read at the next request', () => {
  const dir = tempDir('cockpit-token-');
  const token = tokenSource({ mode: 'file', dir, port: 4711 });
  const old = token();
  const rotated = writeToken(tokenFile(dir, 4711));
  assert.notEqual(rotated, old);
  assert.equal(token(), rotated);
});

test("with 'memory' nothing is written, and each start has its own token", () => {
  const dir = join(tempDir('cockpit-token-'), 'cockpit');
  const a = tokenSource({ mode: 'memory', dir, port: 4711 });
  assert.equal(a(), a());
  assert.notEqual(tokenSource({ mode: 'memory', dir, port: 4711 })(), a());
  assert.equal(existsSync(dir), false);
});

test('a token file that holds no token stops with a sentence naming it; a missing one reads as none', () => {
  const dir = tempDir('cockpit-token-');
  const file = tokenFile(dir, 4711);
  assert.equal(readToken(file), null);
  writeFileSync(file, 'not a token\n');
  assert.throws(() => tokenSource({ mode: 'file', dir, port: 4711 })(), new RegExp(`the cockpit token file ${file.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} holds no token: delete it`));
  assert.throws(() => readToken(dir), /EISDIR/, 'any other read error is not taken for a missing file');
});

/** A factory folder whose local.mjs has the given fields, with the targets `api` and `web`, and the cockpit folder beside it. */
function factoryRoot(fields, { targets = ['api', 'web'] } = {}) {
  const r = tempDir('cockpit-link-');
  mkdirSync(join(r, 'targets'));
  writeFileSync(join(r, 'local.mjs'), `export default ${JSON.stringify({ owner: 'alex', ...fields })};\n`);
  for (const t of targets) writeFileSync(join(r, 'targets', `${t}.mjs`), `export default ${JSON.stringify({ repo: `me/${t}`, baseBranch: 'main' })};\n`);
  return { r, dir: join(r, 'cockpit') };
}

test('cockpit-link prints the lasting link, makes the token when missing, and --new rotates it', async () => {
  const { r, dir } = factoryRoot({ webPort: 4799, webToken: 'file' });
  const link = await cockpitLink([], { factoryRoot: r, dir });
  assert.match(link, /^http:\/\/127\.0\.0\.1:4799\/\?t=[0-9a-f]{64}$/);
  assert.equal(await cockpitLink([], { factoryRoot: r, dir }), link, 'the same link until rotated');
  const rotated = await cockpitLink(['--new'], { factoryRoot: r, dir });
  assert.notEqual(rotated, link);
  assert.equal(new URL(rotated).searchParams.get('t'), readToken(tokenFile(dir, 4799)));
  assert.deepEqual(readdirSync(dir), ['token-4799']);
});

test('cockpit-link refuses a factory with its token in memory, no targets, and wrong arguments', async () => {
  const { r, dir } = factoryRoot({});
  await assert.rejects(cockpitLink([], { factoryRoot: r, dir }), /the factory keeps its cockpit token in memory: its link is the one it printed at start/);
  await assert.rejects(cockpitLink(['web'], { factoryRoot: r, dir }), /unknown argument web: the only one is --new/);
  await assert.rejects(cockpitLink(['--old'], { factoryRoot: r, dir }), /unknown argument --old: the only one is --new/);
  const none = factoryRoot({ webPort: 4799, webToken: 'file' }, { targets: [] });
  await assert.rejects(cockpitLink([], { factoryRoot: none.r, dir: none.dir }), /no targets in targets\//);
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(none.dir), false);
});
