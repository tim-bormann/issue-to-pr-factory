// Private git repositories setup takes dependencies from (ADR 0012). Setup gets no credentials,
// so a target lists each one in `privateSources`, as `{ url, via }`, and the factory brings it in by
// that way. `mirror`: a bare mirror per source in the run folder, fetched by the factory with your
// login before each setup, as it fetches `upstream.git` (ADR 0005), read-only for setup, which
// git reaches through `url.<mirror>.insteadOf=<url>`. The list comes from the settings files
// only, never from the branch: setup runs code nobody has read (ADR 0008).
import { existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { run } from './exec.mjs';

/** @typedef {{ url: string, via: 'mirror' }} PrivateSource */

export const WAYS = ['mirror'];

// The folder name of a source: its URL's last part, without `.git`.
const nameOf = (url) => /** @type {string} */ (String(url).replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop());

/**
 * Why `privateSources` cannot be used, or null when it can.
 * @param {unknown} list
 * @returns {string | null}
 */
export function privateSourcesRefusal(list) {
  if (!Array.isArray(list)) return 'privateSources must be a list of { url, via }';
  const seen = new Map();
  for (const s of list) {
    if (s === null || typeof s !== 'object' || typeof s.url !== 'string' || !nameOf(s.url)) return `privateSources: each entry needs a url, not ${JSON.stringify(s)}`;
    if (!WAYS.includes(s.via)) return `privateSources: ${s.url} has via ${JSON.stringify(s.via)}; the ways are ${WAYS.join(', ')}`;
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

/** @param {{ privateSources?: PrivateSource[] }} cfg */
const mirrored = (cfg) => (cfg.privateSources ?? []).filter((s) => s.via === 'mirror');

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

// The factory's own git, unconfined, with your login: the mirror is a repo no agent writes.
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/**
 * Brings every mirrored source up to date: a new one is cloned, an existing one fetched. Stops at
 * the first failure, naming the source.
 * @param {{ runDir?: string, privateSources?: PrivateSource[] }} cfg
 * @param {{ git?: (args: string[]) => Promise<{ code: number, stdout: string, stderr: string }> }} [deps] for tests
 * @returns {Promise<{ ok: boolean, failed: string | null, output: string }>}
 */
export async function syncMirrors(cfg, { git = (args) => run('git', [...SAFE, ...args], { timeoutMs: 600_000 }) } = {}) {
  for (const { url } of mirrored(cfg)) {
    const mirror = mirrorOf(/** @type {string} */ (cfg.runDir), url);
    const r = await queued(() => {
      if (existsSync(join(mirror, 'HEAD'))) return git(['-C', mirror, 'remote', 'update', '--prune']);
      mkdirSync(dirname(mirror), { recursive: true });
      return git(['clone', '-q', '--mirror', url, mirror]);
    });
    if (r.code !== 0) return { ok: false, failed: `fetching the private source ${url}`, output: (r.stderr || r.stdout).trim().slice(-4000) };
  }
  return { ok: true, failed: null, output: '' };
}

/**
 * What setup reads and gets in its environment for the mirrored sources: each mirror read-only,
 * and git's url rewrite to it, appended to any GIT_CONFIG_* the target's env sets. The URL with
 * and without `.git` both rewrite to the mirror; git takes the longest match.
 * @param {{ runDir?: string, privateSources?: PrivateSource[] }} cfg
 * @param {Record<string, string>} targetEnv the target's env as setup gets it
 * @returns {{ read: string[], env: Record<string, string> }}
 */
export function mirrorAccess(cfg, targetEnv) {
  const sources = mirrored(cfg);
  if (!sources.length) return { read: [], env: {} };
  let n = Number(targetEnv.GIT_CONFIG_COUNT ?? 0);
  /** @type {Record<string, string>} */
  const env = {};
  const read = [];
  for (const { url } of sources) {
    const mirror = mirrorOf(/** @type {string} */ (cfg.runDir), url);
    read.push(mirror);
    const bare = url.replace(/\/+$/, '').replace(/\.git$/, '');
    for (const from of [bare, `${bare}.git`]) {
      env[`GIT_CONFIG_KEY_${n}`] = `url.file://${mirror}.insteadOf`;
      env[`GIT_CONFIG_VALUE_${n}`] = from;
      n += 1;
    }
  }
  env.GIT_CONFIG_COUNT = String(n);
  return { read, env };
}
