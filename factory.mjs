#!/usr/bin/env node
// Start: npm start (every target that is not paused) or npm start -- <target> …; npm run start:local [<target> …]    Stop: Ctrl-C or the cockpit's Stop factory (finish running work), again (kill now).
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTargets, readOthers, cloneUrl, parseFactoryArgs } from './lib/settings.mjs';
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
import { recover, tickTargets, cleanup, reportMerged, clearClosedStops, acquireLock, checkLock, stopRun, preflight, useOwnerAccount, gitIdentity, pollLine, loopState } from './lib/loop.mjs';
import { driftWarnings, configuredPaths, firewallLine, pollText, portTakenWarning, setupNetworkWarning, setupTokenWarning, staleBuildWarning } from './lib/startup.mjs';
import { look, paint } from './lib/look.mjs';
import { screen } from './lib/screen.mjs';
import { terminalLog } from './lib/live.mjs';
import { cockpit } from './lib/cockpit.mjs';
import { factoryStarted, stopping as stoppingLine, finishing, stopped, warning, targetLog, targetHalted, targetLeftOut } from './lib/log-lines.mjs';
import { startWeb } from './lib/web.mjs';
import { targetCockpit, cockpitTargets } from './lib/cockpit-api.mjs';
import { BACKLOG } from './lib/ready.mjs';
import { tokenSource, LASTING_SEC } from './lib/cockpit-token.mjs';
import { homeNetwork } from './lib/cert.mjs';
/** @import { TargetSettings } from './lib/settings.mjs' */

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
let args, read, readOpts;
try {
  args = parseFactoryArgs(process.argv.slice(2));
  // FACTORY_PAGE_DIR: where local.web.json lives instead of the factory folder. FACTORY_SETTINGS_DIR: likewise for local.mjs
  // and targets/. Only the behaviour tests set them, so the owner's own settings never go over a test world's target.
  readOpts = { factoryRoot, settingsDir: process.env.FACTORY_SETTINGS_DIR || factoryRoot, pageDir: process.env.FACTORY_PAGE_DIR || factoryRoot, local: args.local };
  read = await readTargets(args.targets, readOpts);
} catch (e) { cannotRun(e.message); process.exit(1); }
// The factory-wide settings (owner, pollSec, maxParallel, webPort, …) are the same in every target's: the first one's are read.
const { cfg } = read.targets[0];
// Also when only one of the targets asked for can be served: what is said then must hold for the next start too.
const several = read.targets.length + read.failed.length > 1;
/** @type {Record<string, string>} */
const repos = Object.fromEntries(read.targets.map((t) => [t.cfg.target, t.cfg.repo]));
// What the factory does by itself goes out as its bot: gh in the bot's folder, and pushes with the bot's credentials.
// What the person does on the cockpit goes through their own gh login (`gh`). Without a bot both are the person's.
const botGh = gh.asBot(cfg.botGhDir);
// Read once: which version of the factory built each pull request.
const head = await run('git', ['-C', factoryRoot, 'describe', '--tags', '--always', '--dirty']);
const factoryCommit = head.code === 0 && head.stdout.trim() ? head.stdout.trim() : 'unknown';
const show = screen({ repo: (target) => repos[target ?? ''] ?? cfg.repo, columns: process.stdout.columns, stream: process.stdout, now: Date.now, pollSec: () => cfg.pollSec }); // read each poll: the cockpit may change it
// On a terminal the footer goes under the log, and Ctrl-C arrives as a key: it does what SIGINT does.
const out = terminalLog({ show, out: process.stdout, input: process.stdin, env: process.env, targets: Object.keys(repos),
  stop: (issue, target) => stopRun(bundles, issue, target), onInterrupt: process.emit.bind(process, 'SIGINT') });
process.on('exit', () => out.close()); // also after a crash or process.exit: the terminal goes back to normal
// The cockpit page's state, fed every log line; the page itself starts before the targets do, unless webPort is null.
const view = cockpit({ repo: read.targets.length > 1 ? `${read.targets.length} repos` : cfg.repo, repos, pollSec: () => cfg.pollSec }); // pollSec is read at each check line, like the terminal's
/** @type {Awaited<ReturnType<typeof startWeb>> | null} */
let web = null;
const log = (msg) => { if (view.feed(msg, Date.now())) web?.changed(); const line = show(new Date().toTimeString().slice(0, 8), msg); if (line !== null) out.print(line); };
// Parallel runs take turns at their check runs, cfg.maxParallelChecks at a time.
// stopping: once Ctrl-C or SIGTERM came, a poll starts no more runs.
const usage = () => planUsage({ url: cfg.planUsageUrl });
// Shared by every target: one CPU for the check runs, one plan, one maxParallel (read each poll: the cockpit may change it).
const checkSlots = slots(cfg.maxParallelChecks);
const shared = { maxParallel: () => cfg.maxParallel, factoryLog: log, planUsage: usage, stopping: () => stopping, onError: (b, e) => haltTarget(b, e) };
/**
 * One target's bundle (lib/loop.mjs): its settings, gh, workspace, board and runs. Nothing in it is another target's.
 * Its lines, about the target or one of its issues, name it first; the factory's own lines go to log.
 * @param {TargetSettings} settings
 */
const bundleOf = (settings) => {
  const { cfg } = settings, root = cfg.runDir, aboutTarget = targetLog(cfg.target, log);
  const ws = workspace({ root, url: cloneUrl(cfg), base: cfg.baseBranch, botGhDir: cfg.botGhDir }); // checks the clone before each git command
  // Every run from its start until it ends (lib/runs.mjs), so a fatal error can halt them all: after it, runs start no more sessions.
  const board = runBoard({ cfg, gh: botGh, log: aboutTarget });
  // What one run needs (Deps in lib/stages.mjs). downloadImage: images attached to an issue, fetched here, outside the sandbox, for the agents to Read.
  const runDeps = { cfg, root, log: aboutTarget, gh: botGh, ws, runAgent, runSetup, runChecks, runTestFiles, factoryCommit, board, checkSlots,
    downloadImage, planUsage: usage };
  /** @type {string[]} */
  const warnings = []; // its startup warnings, for the cockpit's Repos page
  const warn = (/** @type {string} */ text) => { warnings.push(text); aboutTarget(warning(text)); };
  return { settings, cfg, warnings, warn, log: aboutTarget, gh: botGh, ws, board, halted: () => board.halted() !== null, lock: join(root, 'factory.lock'),
    release: () => {}, running: new Map(), runItem: (item, stage, port) => runItem(item, stage, runDeps, port) };
};
const bundles = read.targets.map(bundleOf);
/** @typedef {ReturnType<typeof bundleOf>} TargetBundle */

// How many runs go on now, in every target.
const runningCount = () => bundles.reduce((n, b) => n + b.running.size, 0);
const state = loopState(); // the usage-limit wait and the issues that waited, kept between polls
let stopping = false, wake = () => {};
// After a fatal error, how long runs get to park and say why on GitHub before the factory kills what is left.
const WRAP_UP_MS = 15_000;
/** @type {(ms: number) => Promise<void>} */
const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); wake = () => { clearTimeout(t); resolve(); }; });
// Frees the locks the targets took; one a target could not take is another factory's and stays.
const release = () => { for (const b of bundles) b.release(); };

// Kills every child process, frees the locks and exits at once. Items left agent:in-progress are re-queued by recover() on the next start.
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
  log(runningCount() ? finishing(runningCount()) : stoppingLine());
  wake();
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', () => process.emit('SIGINT'));
// Windows has no signals to send: a process without a console of its own gets no Ctrl-C, and kill('SIGINT')
// ends it at once. A parent that started the factory with an IPC channel (the behaviour tests) sends 'SIGINT'
// instead. Unreferenced: the channel alone does not keep the factory running.
process.on('message', (m) => { if (m === 'SIGINT') process.emit('SIGINT'); });
process.channel?.unref();

/** @type {Promise<void>[]} */
const halts = []; // each halted target's parking, which goes on next to the other targets' polls
// Halts a board: nothing of its target starts any more, and its running issues are parked with the error, then stopped.
const haltBoard = (/** @type {TargetBundle} */ b, /** @type {string} */ why) => { if (!b.halted()) halts.push(b.board.halt(why)); };
const goingOn = () => bundles.filter((b) => !b.halted()).map((b) => b.cfg.target);
/**
 * A fatal error from one target halts that target only, until the next start (ADR 0012). Its lock stays, so no other
 * factory takes its issues meanwhile. With no target left, the loop stops the factory and says why.
 * @param {TargetBundle} b
 * @param {Error} e
 */
function haltTarget(b, e) {
  if (b.halted()) return;
  haltBoard(b, e.message);
  if (goingOn().length) log(targetHalted(b.cfg.target, e.message, goingOn()));
}

/**
 * What one target needs before its first poll: its lock, its clone, its labels, and its interrupted runs back in the queue.
 * @param {TargetBundle} b
 */
async function startTarget(b) {
  const { cfg, ws } = b;
  mkdirSync(cfg.runDir, { recursive: true });
  b.release = acquireLock(b.lock);
  // Copies a killed run left during its held-out checks. The lock is held, so none of them is in use (ADR 0009).
  ws.removeLeftoverCopies();
  await ws.ensureClone();
  const who = await gitIdentity(b);
  b.log(`commits as ${who.GIT_AUTHOR_NAME} <${who.GIT_AUTHOR_EMAIL}>`);
  if (!(await ws.hasRemoteBranch())) throw new Error(`base branch "${cfg.baseBranch}" not found on ${cfg.repo}`);
  const onBase = await ws.pathsOnBase();
  // A path the base branch ignores is meant to be missing, like targets/ in the factory itself.
  const ignored = await ws.ignoredOnBase(configuredPaths(cfg).filter((p) => !onBase.has(p)));
  for (const w of driftWarnings(cfg, (p) => onBase.has(p) || ignored.has(p))) b.warn(w);
  const network = setupNetworkWarning(cfg);
  if (network) b.warn(network);
  const token = setupTokenWarning(cfg);
  if (token) b.warn(token);
  const labels = await b.gh.listLabels(cfg);
  for (const l of [...Object.values(cfg.triggers), ...Object.values(cfg.states), BACKLOG])
    if (!labels.includes(l)) { await b.gh.createLabel(cfg, l); b.log(`created label ${l}`); }
  await recover(b);
}

/** @type {Map<TargetBundle, string>} */
const leftOut = new Map(); // why a target could not start
// How a target does, for the cockpit's Repos page.
/** @param {TargetBundle} b @returns {Pick<import('./lib/cockpit-types.mjs').TargetInfo, 'state' | 'error'>} */
const stateOf = (b) => {
  const failed = leftOut.get(b), halted = b.board.halted();
  if (failed !== undefined) return { state: 'left out', error: failed };
  return halted === null ? { state: 'running', error: null } : { state: 'halted', error: halted };
};

/**
 * Starts every target at the same time. One that fails is halted and left out; the others start.
 * @returns {Promise<TargetBundle[]>} the targets that started; throws when none did
 */
async function startTargets() {
  const failed = [...read.failed];
  await Promise.all(bundles.map(async (b) => {
    try { await startTarget(b); } catch (e) {
      leftOut.set(b, e.message);
      haltBoard(b, e.message);
      failed.push({ target: b.cfg.target, error: e.message });
    }
  }));
  const on = goingOn();
  if (!on.length) throw new Error(several ? `no target could start: ${failed.map((f) => `${f.target}: ${f.error}`).join('; ')}` : failed[0].error);
  for (const f of failed) log(targetLeftOut(f.target, f.error, on));
  return bundles.filter((b) => !b.halted());
}

// Serves the cockpit page and prints its link. What goes wrong is a warning: the factory works without the page.
async function startCockpit() {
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
    // One set of routes per target, with its own settings, board and workspace; the person's own gh for every one.
    // settings: what the settings page shows and resets to; a change there goes on every target's cfg itself.
    const access = () => web && { url: web.url, lanUrl: web.lanUrl, lanLink: web.lanLink, fingerprint: home?.fingerprint ?? null };
    const dir = process.env.FACTORY_PAGE_DIR || factoryRoot;
    const others = await readOthers(Object.keys(repos), readOpts);
    const routes = cockpitTargets({ others, targets: bundles.map((b) => ({ cfg: b.cfg, layers: b.settings.layers, warnings: () => b.warnings, state: () => stateOf(b),
      ...targetCockpit({ cfg: b.cfg, gh, board: b.board, log: b.log, factoryLog: log, ws: b.ws, stopFactory, access,
        settings: { dir, file: b.settings.file, layers: b.settings.layers, others: bundles.filter((o) => o !== b).map((o) => o.settings) } }) })) });
    const start = (port) => startWeb({ port, state: view.state, dist: join(webDir, 'dist'), token, lan: home?.lan ?? undefined, routes, log, maxAgeSec: lasting ? LASTING_SEC : null });
    // Another factory, serving other targets, may have the port: this one takes a free port instead.
    web = await start(cfg.webPort).catch((e) => {
      if (e.code !== 'EADDRINUSE' || cfg.webPort === 0) throw e;
      log(warning(portTakenWarning(cfg, { several })));
      return start(0);
    });
    // Printed, never logged: the link holds the token, and the log feeds the page's state. A lasting token
    // without a terminal (a service, whose output is kept) is not printed at all: cockpit-link gives it.
    const hidden = lasting && !process.stdout.isTTY;
    const linkOf = (link) => (hidden ? `${new URL(link).origin}/ (the link: npm run cockpit-link)` : link);
    out.print(`cockpit: ${linkOf(web.link)}`);
    if (web.lanLink !== null) {
      out.print(`cockpit (home network): ${linkOf(web.lanLink)}`);
      out.print(`certificate fingerprint: ${home?.fingerprint}`);
      out.print(firewallLine(new URL(web.lanLink).hostname, Number(new URL(web.url).port))); // both listen on the same port
    } else if (web.lanError !== null) log(warning(`cockpit not on the home network: ${web.lanError}`));
  } catch (e) { log(warning(e.message)); }
}

// A target another factory serves stops this one before it does anything: two must never share a target's issues.
try { for (const b of bundles) checkLock(b.lock); } catch (e) { console.error(e.message); process.exit(1); }

try {
  for (const w of read.factoryWarnings) log(warning(w));
  for (const b of bundles) for (const w of b.settings.warnings) b.warn(w);
  // Without a bot, gh may act as the owner by the owner's token when another account is active (lib/loop.mjs).
  if (await useOwnerAccount({ run, gh, cfg })) log(`gh acts as ${cfg.owner}, the owner`);
  await preflight({ run, gh: botGh, ownerGh: gh, cfg });
  if (cfg.webPort !== null) await startCockpit();
  const served = (await startTargets()).map(({ cfg: c }) => `${c.repo} (${c.target}${args.local ? `, local: ${c.model}` : ''})`);
  log(factoryStarted(`for ${served.join(', ')} at ${factoryCommit} — polling every ${pollText(cfg.pollSec)}, up to ${cfg.maxParallel} at a time${
    read.paused.length ? `; paused: ${read.paused.join(', ')}` : ''}`));
  while (!stopping) {
    // Every target at the same time: a slow one does not slow the others' cleanup. tickTargets waits for all of
    // them, though, so one that hangs stops every target from starting runs (see the limit in tickTargets).
    // An error here comes from one target, so only that one halts.
    await Promise.all(bundles.filter((b) => !b.halted()).map(async (b) => {
      try {
        await b.ws.checkClone(); // a session may have planted config: stop the whole target, not just one run
        await cleanup(b, b.running);
        await reportMerged(b); // says on each auto-merged pull request GitHub merged that it did, once
        await clearClosedStops(b, b.running); // a closed issue or pull request needs nothing from the owner any more
      } catch (e) { haltTarget(b, e); }
    }));
    const started = await tickTargets(shared, bundles, state);
    if (!goingOn().length) {
      throw new Error(several ? `every target halted: ${bundles.map((b) => `${b.cfg.target}: ${b.board.halted()}`).join('; ')}` : bundles[0].board.halted() ?? '');
    }
    // After every poll, so the screen always says when the next one comes.
    const line = await pollLine({ cfg, planUsage: usage }, runningCount(), started.length, state);
    if (line) log(line);
    if (!stopping) await sleep(cfg.pollSec * 1000); // Ctrl-C during the poll: wake() had no sleep to end
  }
  await Promise.all([...halts, ...bundles.flatMap((b) => [...b.running.values()])]);
  log(stopped());
} catch (e) {
  out.close();
  cannotRun(e.message);
  // An error that is not one target's, or no target is left: everything halts.
  // Runs still going would carry on after the locks are free, where a second factory could take the same issues.
  // So the factory first parks every running issue itself (agent:needs-human and a comment with the error),
  // also runs between sessions, then stops each run's session and waits for the runs to end.
  // A run's own stop path (git, then gh) may be slow, so it says nothing more once parked.
  // What has not wrapped up after WRAP_UP_MS is killed, and recover() re-queues its item on the next start.
  stopping = true;
  const wrapUp = async () => {
    for (const b of bundles) haltBoard(b, e.message);
    await Promise.all(halts);
    await Promise.all(bundles.flatMap((b) => [...b.running.values()]));
  };
  await Promise.race([wrapUp(), new Promise((resolve) => setTimeout(resolve, WRAP_UP_MS))]);
  killNow(1);
} finally {
  out.close();
  await web?.close();
  release();
}
