import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';

// Live child processes, so the stop button can kill them.
export const children = new Set();

// Windows has no process groups: there the whole tree under the child is killed, always forcibly.
export function killGroup(child, signal = 'SIGKILL', platform = process.platform) {
  if (platform === 'win32') {
    const r = spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    if (r.status !== 0) try { child.kill(signal); } catch { /* already gone */ }
    return;
  }
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* already gone */ } }
}

/**
 * The environment a child gets. Windows names variables without regard to case, but a copy of its environment
 * can hold both Path and PATH, and which one the child then sees is undefined: there each name is kept once,
 * the value set last winning (an explicit PATH over the Path copied from the factory's own environment).
 * @param {Record<string, string | undefined>} env
 * @param {NodeJS.Platform} [platform]
 */
export function envFor(env, platform = process.platform) {
  if (platform !== 'win32') return env;
  const byName = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), [k, v]]));
  return Object.fromEntries(byName.values());
}
const envGet = (env, name) => Object.entries(env).findLast(([k]) => k.toUpperCase() === name)?.[1];

const isFile = (p) => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
// `#!/usr/bin/env node`, `#!/usr/bin/node` and the like; not a shebang that passes node options.
const nodeShebang = (file) => {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(128);
    const line = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0)).split(/\r?\n/)[0].trimEnd();
    return /^#!\s*(?:\/usr\/bin\/env\s+)?\S*\bnode$/.test(line);
  } finally { closeSync(fd); }
};

/**
 * What to spawn for `cmd`. Elsewhere `cmd` as it is. On Windows spawn without a shell finds only .exe and .com and
 * runs no script, so the name is looked up here: in PATH, folder after folder, with PATHEXT. A file whose first line
 * is a node shebang (npm's bins, the tests' fakes) runs under this node, as cross-spawn does
 * (github.com/moxystudio/node-cross-spawn, lib/parse.js); the factory has no runtime dependencies, so it is these few
 * lines. A .cmd or .bat would need cmd.exe, whose quoting is not safe for arguments an agent wrote (CVE-2024-27980):
 * it is refused, as is any other file Windows cannot start. A name found nowhere is spawned as given, and the spawn
 * reports ENOENT as it does elsewhere.
 * @param {string} cmd
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env the child's
 * @param {string} [cwd] where a relative path in cmd starts
 * @param {NodeJS.Platform} [platform]
 * @returns {{ file: string, args: string[] } | { refused: string }}
 */
export function commandFor(cmd, args, env, cwd, platform = process.platform) {
  if (platform !== 'win32') return { file: cmd, args };
  const exts = (envGet(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase());
  // A name with an extension is tried as it is first; one without, with PATHEXT first, as Windows itself does.
  const names = (base) => (extname(base) ? [base, ...exts.map((e) => base + e)] : [...exts.map((e) => base + e), base]);
  const dirs = isAbsolute(cmd) ? [''] : /[\\/]/.test(cmd) ? [cwd ?? process.cwd()] : (envGet(env, 'PATH') ?? '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const file of names(dir ? join(dir, cmd) : cmd).filter(isFile)) {
      const ext = extname(file).toLowerCase();
      if (ext === '.exe' || ext === '.com') return { file, args };
      if (['', '.js', '.mjs', '.cjs'].includes(ext) && nodeShebang(file)) return { file: process.execPath, args: [file, ...args] };
      return { refused: ext === '.cmd' || ext === '.bat'
        ? `${file} is a batch file; it would run through cmd.exe, which the factory does not do (CVE-2024-27980)`
        : `${file} is not a program Windows can start: neither an .exe nor a script with a node shebang` };
    }
  }
  return { file: cmd, args };
}

// Runs a program. Never throws and never rejects: a non-zero exit, a missing
// program, a timeout and going idle are all reported in the result.
// inheritEnv: false gives the program exactly `env`, nothing of the factory's own environment.
/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Record<string, string>, timeoutMs?: number, input?: string, inheritEnv?: boolean,
 *   onLine?: (line: string) => void, signal?: AbortSignal, idleMs?: number, raw?: boolean }} [opts]
 *   onLine: gets each stdout line as it arrives, without its line break; stdout is still collected whole.
 *   signal: aborting it kills the program's process group, as a timeout does; the result then says stopped.
 *   idleMs: no new stdout line for this long kills the process group, as a timeout does; the result then says idle
 *   (idle is in the result only with idleMs).
 *   raw: stdout comes as undecoded `bytes` and the text `stdout` stays empty; not for use with onLine or idleMs.
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, timedOut: boolean, stopped?: boolean, idle?: boolean, bytes?: Buffer }>}
 */
export function run(cmd, args, { cwd, env, timeoutMs, input, inheritEnv = true, onLine, signal, idleMs, raw = false } = {}) {
  const childEnv = envFor(env ? (inheritEnv ? { ...process.env, ...env } : env) : process.env);
  const how = commandFor(cmd, args, childEnv, cwd);
  return new Promise((resolve) => {
    let stdout = '', stderr = '', timedOut = false, stopped = false, idle = false, timer, idleTimer, settled = false, partial = '';
    const chunks = [];
    /** @type {import('node:child_process').ChildProcessByStdio<any, import('node:stream').Readable, import('node:stream').Readable> | undefined} */
    let child;
    const stop = () => { stopped = true; killGroup(child); };
    const awake = () => {
      if (!idleMs || settled) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { idle = true; killGroup(child); }, idleMs);
    };
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(idleTimer);
      signal?.removeEventListener('abort', stop);
      children.delete(child);
      if (onLine && partial) onLine(partial);
      resolve({ code, stdout, stderr, timedOut, stopped, ...(idleMs ? { idle } : {}), ...(raw ? { bytes: Buffer.concat(chunks) } : {}) });
    };
    if ('refused' in how) { stderr = how.refused; done(127); return; }
    // detached: own process group, so a kill reaches grandchildren (npm → node → chromium). Not on Windows: there it
    // means no console at all, and every console program the child starts (git starts git, npm starts node) gets a new
    // one, a window on the screen. Without it, windowsHide gives the child a console of its own with no window, which
    // its children share; the factory's Ctrl-C does not reach it, and taskkill /T stops the tree (killGroup).
    child = spawn(how.file, how.args, {
      cwd, env: childEnv, detached: process.platform !== 'win32', windowsHide: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    children.add(child);
    // As UTF-8 streams: a character split across two chunks is held back until it is whole.
    if (!raw) child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      if (raw) { chunks.push(d); return; }
      stdout += d;
      if (!onLine && !idleMs) return;
      const lines = (partial + d).split('\n');
      partial = lines.pop();
      if (lines.length) awake();
      for (const line of lines) onLine?.(line);
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { stderr += String(e.message); done(127); });
    child.on('close', (code) => done(code));
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop);
    awake();
    if (timeoutMs) timer = setTimeout(() => { timedOut = true; killGroup(child); }, timeoutMs);
  });
}
