// The cockpit's token (ADR 0011). With webToken 'memory' (the default) it is new at every start and held in
// memory only. With 'file' it is kept in an owner-only file per port in the cockpit's folder, beside the
// certificate key, so a bookmark and its cookie outlive a factory restart. Deleting the file, or
// npm run cockpit-link -- <target> --new, makes a new one, which logs every browser out.
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { newToken } from './web-auth.mjs';

const TOKEN = /^[0-9a-f]{64}$/;

/** How long the cookie lasts with webToken 'file': 400 days, the cap RFC 6265bis sets and browsers enforce. */
export const LASTING_SEC = 400 * 24 * 60 * 60;

/**
 * The token file of a port.
 * @param {string} dir the cockpit's folder, `~/.config/issue-to-pr-factory/cockpit/`
 * @param {number} port
 */
export const tokenFile = (dir, port) => join(dir, `token-${port}`);

/**
 * Makes a new token and writes it, readable by the owner only. It is written beside the file and renamed
 * over it: a reader never sees half a token, and the new inode changes the file's stamp even when the
 * rewrite falls in the same millisecond with the same size.
 * @param {string} file
 * @returns {string}
 */
export function writeToken(file) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  const token = newToken();
  const part = `${file}.${process.pid}.part`;
  writeFileSync(part, `${token}\n`, { mode: 0o600 });
  chmodSync(part, 0o600);
  renameSync(part, file);
  return token;
}

/**
 * The token in a file, or null when there is no file.
 * @param {string} file
 * @returns {string | null}
 * @throws a plain sentence when the file holds no token
 */
export function readToken(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
  const token = text.trim();
  if (!TOKEN.test(token)) throw new Error(`the cockpit token file ${file} holds no token: delete it, and the factory makes a new one`);
  return token;
}

/** What tells a changed file apart, or null without one. @param {string} file */
function stampOf(file) {
  try {
    const s = statSync(file);
    return `${s.ino}:${s.mtimeMs}:${s.size}`;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * The token each request is checked against. With 'file' it is read again when the file changes, and a
 * deleted file gives a new one at the next request, so a rotation needs no restart.
 * @param {{ mode: 'memory' | 'file', dir: string, port: number }} where
 * @returns {() => string}
 */
export function tokenSource({ mode, dir, port }) {
  if (mode !== 'file') {
    const token = newToken();
    return () => token;
  }
  const file = tokenFile(dir, port);
  /** @type {string | null} */
  let token = null;
  /** @type {string | null} */
  let stamp = null;
  return () => {
    const now = stampOf(file);
    if (token === null || now === null || now !== stamp) {
      token = readToken(file) ?? writeToken(file);
      stamp = stampOf(file);
    }
    return token;
  };
}
