#!/usr/bin/env node
// Start: npm start [-- <target>], or npm run start:local [<target>]    Stop: Ctrl-C or the cockpit's Stop factory (finish running work), again (kill now).
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSettings, cloneUrl, parseFactoryArgs } from './lib/settings.mjs';
import { run, children, killGroup } from './lib/exec.mjs';
import * as gh from './lib/github.mjs';
import { workspace } from './lib/workspace.mjs';
import { runAgent } from './lib/agent.mjs';
import { planUsage } from './lib/plan.mjs';
import { runChecks, runSetup, runTestFiles } from './lib/checks.mjs';
import { runItem } from './lib/stages.mjs';
import { runBoard } from './lib/runs.mjs';
import { downloadImage } from './lib/images.mjs';
import { slots } from './lib/slots.mjs';
import { recover, tick, cleanup, reportMerged, clearClosedStops, acquireLock, preflight, useOwnerAccount, gitIdentity, pollLine, loopState } from './lib/loop.mjs';
import { driftWarnings, configuredPaths, firewallLine, pollText, portTakenWarning, setupNetworkWarning, setupTokenWarning, staleBuildWarning } from './lib/startup.mjs';
import { look, paint } from './lib/look.mjs';
import { screen } from './lib/screen.mjs';
import { terminalLog } from './lib/live.mjs';
import { cockpit } from './lib/cockpit.mjs';
import { factoryStarted, stopping as stoppingLine, finishing, stopped, warning } from './lib/log-lines.mjs';
import { startWeb } from './lib/web.mjs';
import { cockpitRoutes } from './lib/cockpit-api.mjs';
import { BACKLOG } from './lib/ready.mjs';
import { tokenSource, LASTING_SEC } from './lib/cockpit-token.mjs';
import { homeNetwork } from './lib/cert.mjs';
/** @import { Config } from './lib/settings.mjs' */

const cannotRun = (why) => { const msg = `factory cannot run: ${why}`; const { icon, tone } = look(msg); console.error(paint(`${icon} ${msg}`, tone, process.stderr)); };

const factoryRoot = dirname(fileURLToPath(import.meta.url));
// FACTORY_WEB_DIR: the cockpit page's folder instead of web/. Only the behaviour tests set it.
const webDir = process.env.FACTORY_WEB_DIR || join(factoryRoot, 'web');

// When a file was last changed, or null when it is missing.
const changedAt = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null;
// Every file under web/<dir>, or none when it is missing.
const filesUnder = (dir) => {
  const at = join(webDir, dir);
  return statSync(at, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(at, { recursive: true, encoding: 'utf8' }).map((f) => join(at, f)) : [];
};
// The newest change among what the page build reads: src/ but its *.test.ts files, public/, index.html, vite.config.ts and package.json.
const sourceChangedAt = () => {
  const files = [
    ...['index.html', 'vite.config.ts', 'package.json'].map((f) => join(webDir, f)),
    ...filesUnder('src').filter((f) => !f.endsWith('.test.ts')),
    ...filesUnder('public'),
  ];
  return Math.max(0, ...files.map((f) => statSync(f, { throwIfNoEntry: false })).filter((s) => s?.isFile()).map((s) => s.mtimeMs));
};
/** @type {Config} */
let cfg;
let args, settings;
// settings: what the cockpit's settings page shows and resets to; changes there go on cfg itself.
try {
  args = parseFactoryArgs(process.argv.slice(2));
  // FACTORY_PAGE_DIR: where local.web.json lives instead of the factory folder. Only the behaviour tests set it,
  // so the owner's page settings never go over a test world's target.
  const pageDir = process.env.FACTORY_PAGE_DIR || factoryRoot;
  const read = await readSettings(args.target, { factoryRoot, pageDir, local: args.local });
  cfg = read.cfg;
  settings = { dir: pageDir, file: read.file, layers: read.layers };
} catch (e) { cannotRun(e.message); process.exit(1); }
const root = cfg.runDir;
const ws = workspace({ root, url: cloneUrl(cfg), base: cfg.baseBranch }); // checks the clone before each git command
const show = screen({ repo: cfg.repo, columns: process.stdout.columns, stream: process.stdout, now: Date.now, pollSec: () => cfg.pollSec }); // read each poll: the cockpit may change it
// Every run from its start until it ends (lib/runs.mjs), so a fatal error can halt them all: after it, runs start no more sessions.
// Made before the footer, so its `k` always finds the board; log is read only when the board logs.
const board = runBoard({ cfg, gh, log: (m) => log(m) });
// On a terminal the footer goes under the log, and Ctrl-C arrives as a key: it does what SIGINT does.
const out = terminalLog({ show, out: process.stdout, input: process.stdin, env: process.env, stop: board.stop, onInterrupt: process.emit.bind(process, 'SIGINT') });
process.on('exit', () => out.close()); // also after a crash or process.exit: the terminal goes back to normal
// The cockpit page's state, fed every log line; the page itself starts after `factory started`, unless webPort is null.
const view = cockpit({ repo: cfg.repo, pollSec: () => cfg.pollSec }); // read at each check line, like the terminal's
/** @type {Awaited<ReturnType<typeof startWeb>> | null} */
let web = null;
const log = (msg) => { if (view.feed(msg, Date.now())) web?.changed(); const line = show(new Date().toTimeString().slice(0, 8), msg); if (line !== null) out.print(line); };
// Read once: which version of the factory built each pull request.
const head = await run('git', ['-C', factoryRoot, 'describe', '--tags', '--always', '--dirty']);
const factoryCommit = head.code === 0 && head.stdout.trim() ? head.stdout.trim() : 'unknown';
// Parallel runs take turns at their check runs, cfg.maxParallelChecks at a time.
// stopping: once Ctrl-C or SIGTERM came, a poll starts no more runs.
// downloadImage: images attached to an issue, fetched here, outside the sandbox, for the agents to Read.
// runDeps is what one run needs (Deps in lib/stages.mjs). The loop gets its own, with runItem already given runDeps.
const usage = () => planUsage({ url: cfg.planUsageUrl });
const runDeps = { cfg, root, log, gh, ws, runAgent, runSetup, runChecks, runTestFiles, factoryCommit, board, checkSlots: slots(cfg.maxParallelChecks),
  downloadImage, planUsage: usage };
const loopDeps = { cfg, log, gh, ws, run, planUsage: usage, stopping: () => stopping,
  runItem: (item, stage, port) => runItem(item, stage, runDeps, port) };

let release;
try { mkdirSync(root, { recursive: true }); release = acquireLock(join(root, 'factory.lock')); } catch (e) { console.error(e.message); process.exit(1); }

const running = new Map();
const state = loopState(); // the usage-limit wait and the issues that waited, kept between polls
let stopping = false, wake = () => {};
// After a fatal error, how long runs get to park and say why on GitHub before the factory kills what is left.
const WRAP_UP_MS = 15_000;
/** @type {(ms: number) => Promise<void>} */
const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); wake = () => { clearTimeout(t); resolve(); }; });

// Kills every child process, frees the lock and exits at once. Items left agent:in-progress are re-queued by recover() on the next start.
const killNow = (code) => {
  for (const child of children) killGroup(child);
  release();
  process.exit(code);
};

// Ctrl-C, SIGTERM and the cockpit's stop button share this: the first lets running work finish, the next kills it.
const interrupt = () => {
  if (stopping) {
    log('killing running agents');
    killNow(130);
  }
  stopping = true;
  log(running.size ? finishing(running.size) : stoppingLine());
  wake();
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', () => process.emit('SIGINT'));
// Windows has no signals to send: a process without a console of its own gets no Ctrl-C, and kill('SIGINT')
// ends it at once. A parent that started the factory with an IPC channel (the behaviour tests) sends 'SIGINT'
// instead. Unreferenced: the channel alone does not keep the factory running.
process.on('message', (m) => { if (m === 'SIGINT') process.emit('SIGINT'); });
process.channel?.unref();

try {
  // Copies a killed run left during its held-out checks. The lock is held, so none of them is in use (ADR 0009).
  ws.removeLeftoverCopies();
  if (await useOwnerAccount(loopDeps)) log(`gh acts as ${cfg.owner}, the target's owner`);
  await preflight(loopDeps);
  await ws.ensureClone();
  const who = await gitIdentity(loopDeps);
  log(`commits as ${who.GIT_AUTHOR_NAME} <${who.GIT_AUTHOR_EMAIL}>`);
  if (!(await ws.hasRemoteBranch())) throw new Error(`base branch "${cfg.baseBranch}" not found on ${cfg.repo}`);
  const onBase = await ws.pathsOnBase();
  // A path the base branch ignores is meant to be missing, like targets/ in the factory itself.
  const ignored = await ws.ignoredOnBase(configuredPaths(cfg).filter((p) => !onBase.has(p)));
  for (const w of driftWarnings(cfg, (p) => onBase.has(p) || ignored.has(p))) log(warning(w));
  const network = setupNetworkWarning(cfg);
  if (network) log(warning(network));
  const token = setupTokenWarning(cfg);
  if (token) log(warning(token));
  const labels = await gh.listLabels(cfg);
  for (const l of [...Object.values(cfg.triggers), ...Object.values(cfg.states), BACKLOG])
    if (!labels.includes(l)) { await gh.createLabel(cfg, l); log(`created label ${l}`); }
  await recover(loopDeps);
  log(factoryStarted(`for ${cfg.repo} (${cfg.target}${args.local ? `, local: ${cfg.model}` : ''}) at ${factoryCommit} — polling every ${pollText(cfg.pollSec)}, up to ${cfg.maxParallel} at a time`));
  if (cfg.webPort !== null) {
    try {
      const stale = staleBuildWarning(changedAt(join(webDir, 'dist', 'index.html')), sourceChangedAt());
      if (stale) log(warning(stale));
      // With webHost set, the page also goes over HTTPS in the home network; without an address or certificate
      // there, a warning, and it stays on 127.0.0.1.
      const cockpitDir = join(homedir(), '.config', 'issue-to-pr-factory', 'cockpit');
      const home = cfg.webHost ? homeNetwork(cfg.webHost, { interfaces: networkInterfaces(), dir: cockpitDir, now: Date.now() }) : null;
      if (home?.error) log(warning(`cockpit not on the home network: ${home.error}`));
      // With webToken 'file' the token outlives restarts, and so does the cookie (ADR 0011).
      const lasting = cfg.webToken === 'file';
      const token = tokenSource({ mode: lasting ? 'file' : 'memory', dir: cockpitDir, port: cfg.webPort });
      token(); // read or made now, so a broken token file stops the page at start
      // The kill waits a moment, so the page gets its answer before the factory exits.
      const stopFactory = () => {
        if (!stopping) { interrupt(); return 'finish'; }
        setTimeout(interrupt, 200);
        return 'kill';
      };
      const routes = cockpitRoutes({ cfg, gh, board, log, ws, settings, stopFactory,
        access: () => web && { url: web.url, lanUrl: web.lanUrl, lanLink: web.lanLink, fingerprint: home?.fingerprint ?? null } });
      const start = (port) => startWeb({ port, state: view.state, dist: join(webDir, 'dist'), token, lan: home?.lan ?? undefined, routes, log, maxAgeSec: lasting ? LASTING_SEC : null });
      // One factory runs per target, so a second one finds the port taken: it takes a free port instead.
      web = await start(cfg.webPort).catch((e) => {
        if (e.code !== 'EADDRINUSE' || cfg.webPort === 0) throw e;
        log(warning(portTakenWarning(cfg)));
        return start(0);
      });
      // Printed, never logged: the link holds the token, and the log feeds the page's state. A lasting token
      // without a terminal (a service, whose output is kept) is not printed at all: cockpit-link gives it.
      const hidden = lasting && !process.stdout.isTTY;
      const linkOf = (link) => (hidden ? `${new URL(link).origin}/ (the link: npm run cockpit-link -- ${cfg.target})` : link);
      out.print(`cockpit: ${linkOf(web.link)}`);
      if (web.lanLink !== null) {
        out.print(`cockpit (home network): ${linkOf(web.lanLink)}`);
        out.print(`certificate fingerprint: ${home?.fingerprint}`);
        out.print(firewallLine(new URL(web.lanLink).hostname, Number(new URL(web.url).port))); // both listen on the same port
      } else if (web.lanError !== null) log(warning(`cockpit not on the home network: ${web.lanError}`));
    } catch (e) { log(warning(e.message)); }
  }
  while (!stopping) {
    await ws.checkClone(); // a session may have planted config: stop the whole factory, not just one run
    await cleanup(loopDeps, running);
    await reportMerged(loopDeps); // says on each auto-merged pull request GitHub merged that it did, once
    await clearClosedStops(loopDeps, running); // a closed issue or pull request needs nothing from the owner any more
    const started = await tick(loopDeps, running, state);
    // After every poll, so the screen always says when the next one comes.
    const line = await pollLine(loopDeps, running.size, started.length, state);
    if (line) log(line);
    if (!stopping) await sleep(cfg.pollSec * 1000); // Ctrl-C during the poll: wake() had no sleep to end
  }
  await Promise.all(running.values());
  log(stopped());
} catch (e) {
  out.close();
  cannotRun(e.message);
  // Runs still going would carry on after the lock is free, where a second factory could take the same issues.
  // So the factory first parks every running issue itself (agent:needs-human and a comment with the error),
  // also runs between sessions, then stops each run's session and waits for the runs to end.
  // A run's own stop path (git, then gh) may be slow, so it says nothing more once parked.
  // What has not wrapped up after WRAP_UP_MS is killed, and recover() re-queues its item on the next start.
  stopping = true;
  const wrapUp = async () => {
    await board.halt(e.message);
    await Promise.all(running.values());
  };
  await Promise.race([wrapUp(), new Promise((resolve) => setTimeout(resolve, WRAP_UP_MS))]);
  killNow(1);
} finally {
  out.close();
  await web?.close();
  release();
}
