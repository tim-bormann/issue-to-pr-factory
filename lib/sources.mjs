// Private git repositories setup takes dependencies from (ADR 0013). Setup gets no credentials of
// yours, so a target lists each one in `privateSources`, as `{ url, via }`, and the factory brings it
// in by that way:
// - `mirror`: a bare mirror per source in the run folder, fetched by the factory with your login
//   before each setup, as it fetches `upstream.git` (ADR 0005), read-only for setup, which git
//   reaches through `url.<mirror>.insteadOf=<url>`.
// - `token`: a read-only token you make for these repositories, in the file `setupTokenFile` names
//   in local.mjs. The factory checks before each setup that it can read each source, then hands it
//   to setup's git through a credential helper for those URLs only. Setup's code can read it.
// The cockpit page may choose another way per source for the next run (privateSourceWays); the
// list itself it cannot change.
// The list comes from the settings files only, never from the branch: setup runs code nobody has
// read (ADR 0008).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { run } from './exec.mjs';
import { expandHome } from './confine.mjs';

/** @typedef {{ url: string, via: 'mirror' | 'token' }} PrivateSource */

export const WAYS = ['mirror', 'token'];

// The variable setup's credential helper reads the token from.
export const TOKEN_VAR = 'FACTORY_SETUP_TOKEN';

// The folder name of a source: its URL's last part, without `.git`.
const nameOf = (url) => /** @type {string} */ (String(url).replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop());
// A URL without a trailing slash or `.git`: git and its tools ask for either form.
const bareOf = (url) => url.replace(/\/+$/, '').replace(/\.git$/, '');

/**
 * Why `privateSources` cannot be used, or null when it can.
 * @param {unknown} list
 * @param {{ setupTokenFile?: string | null }} [cfg] the token way needs setupTokenFile
 * @returns {string | null}
 */
export function privateSourcesRefusal(list, { setupTokenFile = null } = {}) {
  if (!Array.isArray(list)) return 'privateSources must be a list of { url, via }';
  const seen = new Map();
  for (const s of list) {
    if (s === null || typeof s !== 'object' || typeof s.url !== 'string' || !nameOf(s.url)) return `privateSources: each entry needs a url, not ${JSON.stringify(s)}`;
    if (!WAYS.includes(s.via)) return `privateSources: ${s.url} has via ${JSON.stringify(s.via)}; the ways are ${WAYS.join(', ')}`;
    if (s.via === 'token' && !/^https:\/\/[^/]+\/./.test(s.url)) return `privateSources: ${s.url} has via token, which needs an https URL`;
    if (s.via === 'token' && !setupTokenFile) return `privateSources: ${s.url} has via token, which needs setupTokenFile in local.mjs`;
    const name = nameOf(s.url);
    if (seen.has(name)) return `privateSources: ${seen.get(name)} and ${s.url} would share the mirror ${name}.git`;
    seen.set(name, s.url);
  }
  return null;
}

/**
 * Where a source's mirror is.
 * @param {string} runDir
 * @param {string} url
 */
export const mirrorOf = (runDir, url) => join(runDir, 'sources', `${nameOf(url)}.git`);

/** @typedef {{ privateSources?: PrivateSource[], privateSourceWays?: Record<string, string> }} Sources */

/**
 * The way a source is brought in this run: the cockpit page's choice (privateSourceWays), else the
 * settings files'.
 * @param {Sources} cfg
 * @param {PrivateSource} s
 */
export const wayOf = (cfg, s) => cfg.privateSourceWays?.[s.url] ?? s.via;

/** @param {Sources} cfg */
const effective = (cfg) => (cfg.privateSources ?? []).map((s) => ({ ...s, via: /** @type {PrivateSource['via']} */ (wayOf(cfg, s)) }));

/** @param {Sources} cfg @param {PrivateSource['via']} via */
const by = (cfg, via) => effective(cfg).filter((s) => s.via === via);

/**
 * Why the page's choice of ways cannot be used for one target, or null when it can: its sources with their
 * chosen ways must pass as the files' would. The page's file is the factory's, one for every target, so a way
 * for a URL this target does not list is another target's and is not judged here (unknownWays judges it).
 * @param {Sources & { setupTokenFile?: string | null }} cfg
 * @returns {string | null}
 */
export function waysRefusal(cfg) {
  const wrong = privateSourcesRefusal(effective(cfg), cfg);
  return wrong && `privateSourceWays: ${wrong}`;
}

/**
 * The page's ways for URLs that no target lists, as a sentence, or null when every one is some target's source.
 * @param {Record<string, string> | undefined} ways the page's privateSourceWays
 * @param {Sources[]} cfgs every target's settings
 * @returns {string | null}
 */
export function unknownWays(ways, cfgs) {
  const urls = new Set(cfgs.flatMap((c) => (Array.isArray(c.privateSources) ? c.privateSources : []).map((s) => s?.url)));
  const unknown = Object.keys(ways ?? {}).filter((url) => !urls.has(url));
  return unknown.length ? `privateSourceWays: ${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} in no target's privateSources` : null;
}

/**
 * One line per private source, naming the way setup takes it this run, for the run's log.
 * @param {Sources} cfg
 * @returns {string[]}
 */
export function sourceLines(cfg) {
  return (cfg.privateSources ?? []).map((s) => `setup takes ${s.url} by ${wayOf(cfg, s)}${wayOf(cfg, s) === s.via ? '' : ' (chosen on the cockpit page)'}`);
}

// Two runs of a target share its mirrors; two fetches at once fight over a mirror's ref locks.
/** @type {Promise<void>} */
let queue = Promise.resolve();
/**
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
const queued = (fn) => {
  const r = queue.then(fn);
  queue = r.then(() => {}, () => {});
  return r;
};

// The factory's own git, unconfined: the mirror is a repo no agent writes.
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
/** @typedef {(args: string[], env?: Record<string, string>) => Promise<{ code: number, stdout: string, stderr: string }>} Git */
/** @type {Git} */
const realGit = (args, env) => run('git', [...SAFE, ...args], { timeoutMs: 600_000, ...(env ? { env } : {}) });

const failure = (/** @type {string} */ failed, /** @type {{ stdout: string, stderr: string }} */ r) => ({ ok: /** @type {const} */ (false), failed, output: (r.stderr || r.stdout).trim().slice(-4000) });

/**
 * Brings every mirrored source up to date: a new one is cloned, an existing one fetched, with your
 * login. Stops at the first failure, naming the source.
 * @param {{ runDir?: string, privateSources?: PrivateSource[] }} cfg
 * @param {{ git?: Git }} [deps] for tests
 * @returns {Promise<{ ok: boolean, failed: string | null, output: string }>}
 */
export async function syncMirrors(cfg, { git = realGit } = {}) {
  for (const { url } of by(cfg, 'mirror')) {
    const mirror = mirrorOf(/** @type {string} */ (cfg.runDir), url);
    const r = await queued(() => {
      if (existsSync(join(mirror, 'HEAD'))) return git(['-C', mirror, 'remote', 'update', '--prune']);
      mkdirSync(dirname(mirror), { recursive: true });
      return git(['clone', '-q', '--mirror', url, mirror]);
    });
    if (r.code !== 0) return failure(`fetching the private source ${url}`, r);
  }
  return { ok: true, failed: null, output: '' };
}

// The credential helper setup's git runs for a token source: the token from the environment, for
// a `get` only. Single-quoted for git's shell.
const HELPER = `!f() { test "$1" = get && echo username=x-access-token && echo "password=$${TOKEN_VAR}"; }; f`;

/**
 * git's config entries that give the token to these URLs and no other: the URL's path counts
 * (useHttpPath) and any helper set before is cleared for them first.
 * @param {string[]} urls
 * @returns {[string, string][]}
 */
function tokenConfig(urls) {
  /** @type {[string, string][]} */
  const entries = [];
  for (const origin of new Set(urls.map((u) => new URL(u).origin))) entries.push([`credential.${origin}.useHttpPath`, 'true']);
  for (const url of urls) {
    for (const form of [bareOf(url), `${bareOf(url)}.git`]) entries.push([`credential.${form}.helper`, ''], [`credential.${form}.helper`, HELPER]);
  }
  return entries;
}

/**
 * The token for the token sources, checked: the file `setupTokenFile` names must hold one, and with
 * it `git ls-remote` must read each source. Run outside the sandbox, with your own credential
 * helpers cleared, so only the token is tried. Stops at the first failure, naming the source.
 * @param {{ privateSources?: PrivateSource[], setupTokenFile?: string | null }} cfg
 * @param {{ git?: Git, home?: string }} [deps] for tests
 * @returns {Promise<{ ok: true, token: string | null } | { ok: false, failed: string, output: string }>} token null when no source uses one
 */
export async function checkToken(cfg, { git = realGit, home } = {}) {
  const sources = by(cfg, 'token');
  if (!sources.length) return { ok: true, token: null };
  const file = expandHome(/** @type {string} */ (cfg.setupTokenFile), home);
  const token = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (!token) return { ok: false, failed: `reading the token for the private source ${sources[0].url}`, output: `${file} is missing or empty: put the token there (setupTokenFile in local.mjs)` };
  for (const { url } of sources) {
    /** @type {[string, string][]} */
    const config = [['credential.helper', ''], ...tokenConfig([url])];
    const env = { PATH: process.env.PATH ?? '', HOME: home ?? process.env.HOME ?? '', GIT_TERMINAL_PROMPT: '0', [TOKEN_VAR]: token, ...gitConfigEnv(config, 0) };
    const r = await git(['ls-remote', '--heads', url], env);
    if (r.code !== 0) return failure(`reading the private source ${url} with the token in ${file}`, r);
  }
  return { ok: true, token };
}

/**
 * Config entries as GIT_CONFIG_KEY_<n> and GIT_CONFIG_VALUE_<n>, numbered from `start`.
 * @param {[string, string][]} entries
 * @param {number} start
 */
function gitConfigEnv(entries, start) {
  /** @type {Record<string, string>} */
  const env = {};
  entries.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${start + i}`] = k;
    env[`GIT_CONFIG_VALUE_${start + i}`] = v;
  });
  env.GIT_CONFIG_COUNT = String(start + entries.length);
  return env;
}

/**
 * What setup reads and gets in its environment for its private sources: each mirror read-only, git's
 * url rewrite to it for the URL with and without `.git` (git takes the longest match), and for the
 * token sources the token with its credential helper. Appended to any GIT_CONFIG_* the target's env sets.
 * @param {{ runDir?: string, privateSources?: PrivateSource[] }} cfg
 * @param {Record<string, string>} targetEnv the target's env as setup gets it
 * @param {string | null} [token] from checkToken
 * @returns {{ read: string[], env: Record<string, string> }}
 */
export function sourceAccess(cfg, targetEnv, token = null) {
  const mirrors = by(cfg, 'mirror');
  const tokens = token ? by(cfg, 'token').map((s) => s.url) : [];
  if (!mirrors.length && !tokens.length) return { read: [], env: {} };
  /** @type {[string, string][]} */
  const entries = [];
  const read = [];
  for (const { url } of mirrors) {
    const mirror = mirrorOf(/** @type {string} */ (cfg.runDir), url);
    read.push(mirror);
    for (const from of [bareOf(url), `${bareOf(url)}.git`]) entries.push([`url.file://${mirror}.insteadOf`, from]);
  }
  entries.push(...tokenConfig(tokens));
  const env = gitConfigEnv(entries, Number(targetEnv.GIT_CONFIG_COUNT ?? 0));
  return { read, env: tokens.length ? { ...env, [TOKEN_VAR]: /** @type {string} */ (token) } : env };
}
