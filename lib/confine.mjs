// The factory's own setup and check runs execute code from a branch nobody has
// reviewed yet, so they run under bwrap like the agents: the system read-only,
// the home folder hidden, writes only to the worktree (and, for setup, the
// target's caches), and checks without network. Setup with setupHosts gets no network
// either, only the factory's proxy, through a bridge inside the sandbox (ADR 0008).
// On Windows there is no bwrap: the factory runs under an account of its own, and that
// account is the boundary (ADR 0014).
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './exec.mjs';
/** @import { Config } from './settings.mjs' */

export const expandHome = (p, home = homedir()) => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);

// '{port}' becomes the run's port, '{runDir}' the target's run folder.
/** @type {(v: unknown, cfg: Partial<Pick<Config, 'runDir'>>, port: number) => string} */
const fill = (v, cfg, port) => String(v).replaceAll('{port}', String(port)).replaceAll('{runDir}', cfg.runDir ?? '');

/**
 * @param {Partial<Pick<Config, 'env' | 'runDir'>>} cfg
 * @param {number} port
 */
export function targetEnv(cfg, port) {
  const env = { CI: '1' };
  for (const [k, v] of Object.entries(cfg.env ?? {})) env[k] = fill(v, cfg, port);
  return env;
}

// The home folder is hidden, so git cannot read ~/.gitconfig: commits made by
// agents and by tests get the user's identity through the environment instead.
// Where the home folder is hidden from the factory itself (its tests, run by an
// agent), the identity the outer factory passed in is used.
let identity;
const readIdentity = async (gitArgs) => {
  const get = async (k, envKey) => (await run('git', [...gitArgs, k])).stdout.trim() || process.env[envKey] || '';
  const [name, email] = [await get('user.name', 'GIT_AUTHOR_NAME'), await get('user.email', 'GIT_AUTHOR_EMAIL')];
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
};
// One factory serves several targets, each with the identity git gives its own clone: kept by the target's run folder.
/** @type {Map<string, Record<string, string>>} */
const byTarget = new Map();
/**
 * The identity for commits of one target: the one resolveGitIdentity found for its run folder, else the global one.
 * @param {string | null} [runDir] the target's run folder (cfg.runDir, the workspace's root); none or null gives the global one
 */
export async function gitIdentityEnv(runDir) {
  const own = typeof runDir === 'string' ? byTarget.get(resolve(runDir)) : undefined;
  if (own) return own;
  if (!identity) identity = await readIdentity(['config', '--global']);
  return identity;
}
// The identity git gives a commit in `dir`, the factory's own clone of the target: its global config and the
// includes there, so a rule that picks the identity by the remote (includeIf "hasconfig:remote.*.url:...")
// gives each target its owner's. With one global identity it is that one. From then on gitIdentityEnv(runDir) returns it.
/** @param {string} dir @param {string} runDir the target's run folder */
export async function resolveGitIdentity(dir, runDir) {
  const id = await readIdentity(['-C', dir, 'config']);
  byTarget.set(resolve(runDir), id);
  return id;
}

// /run holds the user's session sockets (ssh-agent, D-Bus with the keyring,
// systemd --user, which can start processes outside any sandbox), so it is hidden.
// Setup keeps the resolver's folder there, which /etc/resolv.conf may point into.
const RESOLVER = '/run/systemd/resolve';

// Inside the sandbox the bridge listens on this port; the sandbox has its own network, so it is free.
export const PROXY_PORT = 3128;
export const BRIDGE = fileURLToPath(new URL('./proxy-bridge.mjs', import.meta.url));
const PROXY_URL = `http://127.0.0.1:${PROXY_PORT}`;
// Set by the factory, after the target's env: never passed on from the factory's own environment (ADR 0001).
const proxyEnv = (url) => ({ HTTPS_PROXY: url, https_proxy: url, HTTP_PROXY: url, http_proxy: url, npm_config_proxy: url, NODE_USE_ENV_PROXY: '1' });
const PROXY_ENV = proxyEnv(PROXY_URL);

/**
 * The bwrap arguments for one confined run.
 * @param {{ dir: string, source?: string, gitDir?: string, home?: string, network: boolean, proxy?: string | null, read?: string[], write?: string[], env?: Record<string, string> }} opts
 *   source: the folder bound writable at `dir` (default `dir` itself); held-out checks pass a copy of the worktree, so paths stay the same.
 *   proxy: the folder with the factory's proxy socket. Set, the run gets no network, that folder and the bridge read-only, and the proxy env.
 * @returns {string[]}
 */
export function bwrapArgs({ dir, source = dir, gitDir, home = homedir(), network, proxy = null, read = [], write = [], env = {} }) {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/run', '--tmpfs', '/tmp', '--tmpfs', home];
  if (network && existsSync(RESOLVER)) args.push('--ro-bind', RESOLVER, RESOLVER);
  for (const p of read.map((r) => expandHome(r, home))) if (existsSync(p)) args.push('--ro-bind', p, p);
  if (gitDir) args.push('--ro-bind', gitDir, gitDir); // a worktree's git data lives in the clone
  args.push('--bind', source, dir);
  // The worktree's .git file says where its git data is; it must keep pointing into the clone.
  if (existsSync(join(source, '.git'))) args.push('--ro-bind', join(source, '.git'), join(dir, '.git'));
  for (const p of write.map((w) => expandHome(w, home))) { mkdirSync(p, { recursive: true }); args.push('--bind', p, p); }
  if (proxy) args.push('--ro-bind', proxy, proxy, '--ro-bind', BRIDGE, BRIDGE, '--ro-bind', process.execPath, process.execPath);
  if (!network || proxy) args.push('--unshare-net');
  // Own process tree (nothing outlives the run), no terminal, only the given environment.
  args.push('--unshare-pid', '--unshare-ipc', '--unshare-uts', '--new-session', '--die-with-parent', '--clearenv');
  for (const [k, v] of Object.entries(proxy ? { ...env, ...PROXY_ENV } : env)) args.push('--setenv', k, String(v));
  args.push('--chdir', dir);
  return args;
}

// The only variables a confined run sees from the factory's environment: no tokens, no sockets.
const PASSED_ON = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM', 'TZ'];
export const pick = (env, keys) => Object.fromEntries(keys.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));

/**
 * Runs one command under bwrap.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ dir: string, source?: string, gitDir?: string, cfg: Config, port?: number, network: boolean, proxy?: string | null, read?: string[], write?: string[], env?: Record<string, string>, timeoutMs?: number }} opts
 *   source: the folder bound at `dir`, as for bwrapArgs.
 *   proxy: the factory's proxy socket, as startProxy returns it; the command then runs behind the bridge, its only way out.
 *   env: set by the factory after the target's env (setup's private sources, lib/sources.mjs).
 * @returns {ReturnType<typeof run>}
 */
export async function runConfined(cmd, args, { dir, source = dir, gitDir, cfg, port, network, proxy = null, read: extraRead = [], write = [], env: extraEnv = {}, timeoutMs }) {
  if (process.platform === 'win32') return runUnconfined(cmd, args, { source, cfg, port, proxy, write, env: extraEnv, timeoutMs });
  const read = [...(cfg.runtimeRead ?? []), ...(cfg.sandboxRead ?? []), ...extraRead];
  const env = { ...pick(process.env, PASSED_ON), ...(await gitIdentityEnv(cfg.runDir)), ...targetEnv(cfg, port), ...extraEnv };
  const bridge = proxy ? [process.execPath, BRIDGE, proxy, String(PROXY_PORT)] : [];
  return run('bwrap', [...bwrapArgs({ dir, source, gitDir, network, proxy: proxy && dirname(proxy), read, write: write.map((w) => fill(w, cfg, port)), env }), '--', ...bridge, cmd, ...args], { cwd: dir, timeoutMs });
}

// What Windows itself needs to start a program, on top of PASSED_ON: without SystemRoot or PATHEXT
// many programs do not start at all, and without TEMP or the profile folders they cannot find their own.
export const WINDOWS_PASSED_ON = ['SystemRoot', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC'];

/**
 * runConfined on Windows, which has no bwrap: the run is not confined. It can read and write whatever the
 * factory's account can, and reach the network; the account is the boundary (ADR 0014). What stays is the
 * environment: only the variables listed, as --clearenv gives. It runs in `source`, so a held-out check sees the
 * copy's path, not the worktree's. With a proxy (the factory's, on 127.0.0.1, see startProxy) setup gets the
 * proxy env, but nothing makes it use it: on Windows the setupHosts list is a courtesy, not a limit.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ source: string, cfg: Partial<Config>, port?: number, proxy?: string | null, write?: string[], env?: Record<string, string>, timeoutMs?: number }} opts
 *   proxy: `host:port` of the factory's proxy.
 * @returns {ReturnType<typeof run>}
 */
export async function runUnconfined(cmd, args, { source, cfg, port, proxy = null, write = [], env: extraEnv = {}, timeoutMs }) {
  for (const w of write) mkdirSync(expandHome(fill(w, cfg, port)), { recursive: true });
  const env = { ...pick(process.env, [...PASSED_ON, ...WINDOWS_PASSED_ON]), ...(await gitIdentityEnv(cfg.runDir)), ...targetEnv(cfg, port), ...extraEnv };
  return run(cmd, args, { cwd: source, env: proxy ? { ...env, ...proxyEnv(`http://${proxy}`) } : env, inheritEnv: false, timeoutMs });
}
