#!/usr/bin/env node
// Lists the open issues of each target that are ready for the owner to approve, and the
// ones held back with why, as JSON for the factory-approve-issues skill. Ready ones come by priority, then effort.
// node ready.mjs [<target> | --current]
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forEachTarget } from './lib/settings.mjs';
import { readiness, sortReady } from './lib/ready.mjs';
import { notOwn } from './lib/routing.mjs';
import { run } from './lib/exec.mjs';

/** @typedef {{ number: number, title: string, url: string, priority: string | null, effort: string | null }} Ready */
/** @typedef {{ target: string, repo?: string, ready?: Ready[], skipped?: (Ready & { reason: string })[], error?: string }} Report */

async function reportOf(cfg, gh) {
  const issues = await gh.listOpenIssues(cfg);
  const open = issues.map((i) => i.number);
  const ready = [], skipped = [];
  for (const i of issues) {
    // Another factory's issue, or nobody's, would never run here once approved.
    const reason = notOwn({ kind: 'issue', assignees: i.assignees }, cfg)?.reason ?? readiness(i, cfg, open);
    const entry = { number: i.number, title: i.title, url: i.url, priority: i.priority, effort: i.effort };
    if (reason) skipped.push({ ...entry, reason }); else ready.push(entry);
  }
  return { target: cfg.target, repo: cfg.repo, ready: sortReady(ready), skipped };
}

/**
 * The ready and held-back issues of every target, one named target, or the current folder's target,
 * each with its priority and effort; the ready ones in the order to build them (see sortReady).
 * @param {string[]} argv `[]`, `[<target>]` or `['--current']`
 * @param {{ factoryRoot: string, gh: { listOpenIssues: Function }, remote: () => Promise<string> }} deps
 * @returns {Promise<{ ok: boolean, report: Report[] }>} ok is false when a target could not be loaded or read; its entry has `error`
 * @throws when the target is unknown, or --current runs outside a target's folder
 */
export async function runReady(argv, { factoryRoot, gh, remote }) {
  return forEachTarget(argv, { factoryRoot, remote }, (cfg) => reportOf(cfg, gh));
}

async function main(argv) {
  const gh = await import('./lib/github.mjs');
  const remote = async () => (await run('git', ['remote', 'get-url', 'origin'])).stdout.trim();
  const { ok, report } = await runReady(argv, { factoryRoot: dirname(fileURLToPath(import.meta.url)), gh, remote });
  console.log(JSON.stringify(report, null, 2));
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`ready cannot run: ${e.message}`); process.exitCode = 1; });
}
