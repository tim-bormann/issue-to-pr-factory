#!/usr/bin/env node
// The cockpit link when webToken is 'file' (ADR 0011): npm run cockpit-link [-- --new]. One factory has one
// cockpit for all its targets, and webToken and webPort are the factory's (local.mjs).
// It prints the link once, to the terminal only. --new makes a new token first, which logs every browser out,
// a running factory's included (it reads the token file again per request).
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSettings, targetNames } from './lib/settings.mjs';
import { readToken, tokenFile, writeToken } from './lib/cockpit-token.mjs';

/**
 * The link to open, made or rotated as asked.
 * @param {string[]} argv optionally `--new`
 * @param {{ factoryRoot: string, dir: string }} where `dir` the cockpit's folder
 * @returns {Promise<string>}
 * @throws a plain sentence when the factory has no lasting token
 */
export async function cockpitLink(argv, { factoryRoot, dir }) {
  const unknown = argv.filter((a) => a !== '--new');
  if (unknown.length) throw new Error(`unknown argument ${unknown[0]}: the only one is --new`);
  // The factory-wide settings are the same in every target's: the first one's are read, as the factory does.
  const [target] = targetNames(join(factoryRoot, 'targets'));
  if (target === undefined) throw new Error('no targets in targets/');
  const cfg = await loadSettings(target, { factoryRoot });
  if (cfg.webToken !== 'file') {
    throw new Error("the factory keeps its cockpit token in memory: its link is the one it printed at start. Set webToken: 'file' in local.mjs for a link that lasts");
  }
  const file = tokenFile(dir, /** @type {number} */ (cfg.webPort));
  const token = argv.includes('--new') ? writeToken(file) : (readToken(file) ?? writeToken(file));
  return `http://127.0.0.1:${cfg.webPort}/?t=${token}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const where = { factoryRoot: dirname(fileURLToPath(import.meta.url)), dir: join(homedir(), '.config', 'issue-to-pr-factory', 'cockpit') };
  cockpitLink(process.argv.slice(2), where).then(
    (link) => console.log(link),
    (e) => { console.error(`cockpit-link cannot run: ${e.message}`); process.exitCode = 1; },
  );
}
