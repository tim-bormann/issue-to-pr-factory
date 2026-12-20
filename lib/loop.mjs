import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { classify } from './eligibility.mjs';
import { conflictToResolve, ciFailed } from './conflicts.mjs';
import { issueOf, issueOfBranch } from './names.mjs';
import { didNotStart, ciFailed as ciFailedComment, usageLimitWait, mergedByAutoMerge } from './comments.mjs';
import { thread } from './thread.mjs';
import { planLine } from './usage.mjs';
import { resetTime, waitLine, when } from './limit.mjs';
import { priorityRank, sortReady } from './ready.mjs';
import { check, indented, runEnded, runStarted, worktreeRemoved } from './log-lines.mjs';
import { itemLabels } from './labels.mjs';
import { same } from './text.mjs';
import { botOf } from './accounts.mjs';
import { isOwn, notOwn } from './routing.mjs';
/** @import { Config } from './settings.mjs' */
/** @import { Gh, Item } from './github.mjs' */
/** @import { Ws } from './workspace.mjs' */


// After a kill or crash, items are still marked in-progress with nobody behind them. The lock guarantees this
// factory runs once, so all of its own are orphans; another factory's on the same repo may still be running.
/** @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void }} deps */
export async function recover({ gh, cfg, log = () => {} }) {
  const orphans = (await gh.listCandidates(cfg)).filter((i) => i.labels.includes(cfg.states.inProgress) && isOwn(i, cfg));
  await itemLabels({ cfg, gh, log }).requeue(orphans);
  return orphans.map((i) => i.number);
}

// Ask the operating system for a port nobody uses, then let it go for the run to take.
export const freePort = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, () => { const { port } = /** @type {import('node:net').AddressInfo} */ (s.address()); s.close(() => resolve(port)); });
});

/**
 * The loop's own state, kept between polls: the usage-limit wait (see waitForReset), the issues that waited on
 * the last poll, and the labelled items that are not this factory's (lib/routing.mjs), so each is said once.
 * factory.mjs owns one and passes it to tick, pollLine and waitForReset. With several targets the issue keys name
 * the target (see tickTargets). turns: the order in which each target last started a run, made on the first start.
 * @typedef {{ pause: { until: number, told: Set<number | string> } | null, waiting: Set<number | string>, others: Set<number | string>,
 *   turns?: { count: number, last: Map<string, number> } }} LoopState
 * @returns {LoopState}
 */
export const loopState = () => ({ pause: null, waiting: new Set(), others: new Set() });

// The line after a poll: how many run, or "0 eligible" when nothing runs and nothing started; then, during a
// usage-limit wait (state.pause), "usage limit until HH:MM" (with the date when not today); then the account's plan usage.
// null when the poll only started runs that are already over. A failed lookup leaves the plan out.
/**
 * @param {{ cfg: Config, planUsage?: () => Promise<unknown>, now?: () => number }} deps
 * @param {number} running how many run now
 * @param {number} started how many this poll started
 * @param {LoopState} [state]
 * @returns {Promise<string | null>}
 */
export async function pollLine({ cfg, planUsage, now = Date.now }, running, started, state = loopState()) {
  const { pause } = state;
  if (!running && started) return null;
  const plan = cfg.localRun ? '' : planLine(await Promise.resolve().then(() => planUsage?.()).catch(() => null));
  // Only the time when the reset is today; a weekly limit, or one past midnight, needs the date too.
  const reset = pause && now() < pause.until ? when(pause.until) : '';
  const until = reset && (reset.slice(0, 10) === when(now()).slice(0, 10) ? reset.slice(-5) : reset);
  return check({ running, until, plan });
}

// An issue title is text from GitHub: no control characters (escape codes included), one line, at most 80 characters.
export function shortTitle(title) {
  // Tabs and line breaks become spaces; other control characters go.
  const t = String(title ?? '').replace(/[\t\n\v\f\r]/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim();
  // Count and cut by code points so an emoji is never split in half.
  const cs = [...t];
  return cs.length > 80 ? `${cs.slice(0, 79).join('')}…` : t;
}

/**
 * After a run stopped at the usage limit: starts a wait until the reset (lib/limit.mjs), or makes the current one
 * longer, and says so once: a line in the terminal per wait, a comment on each item that waits.
 * Sets state.pause ({ until, told }), which tick reads; asks the plan lookup when the limit has no reset time of its own.
 * @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void, factoryLog?: (msg: string) => void, now?: () => number, planUsage?: () => Promise<unknown> }} deps
 *   factoryLog: for the wait's line, which is the factory's, not one target's; log when left out
 * @param {Item} item
 * @param {number | string} key the item's key in pause.told (see tickTargets)
 * @param {{ type: string | null, resetsAt: number | null }} limit
 * @param {LoopState} state
 */
async function waitForReset(deps, item, key, limit, state) {
  const { log = () => {}, factoryLog = log, now = Date.now } = deps;
  const own = typeof limit.resetsAt === 'number' && limit.resetsAt > now();
  const plan = own ? null : await Promise.resolve().then(() => deps.planUsage?.()).catch(() => null);
  const until = resetTime(limit, /** @type {any} */ (plan), now());
  const current = state.pause && now() < state.pause.until ? state.pause : null;
  // A new wait, or a later reset than the one already said: either way, news. Items already told are not told again.
  if (!current || until > current.until) {
    state.pause = { until, told: current?.told ?? new Set() };
    factoryLog(waitLine(until));
  }
  await tell(deps, state.pause, item, key);
}

// The comment on one waiting item, once per wait.
/** @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void }} deps @param {{ until: number, told: Set<number | string> }} pause @param {Item} item @param {number | string} key */
async function tell({ gh, cfg, log = () => {} }, pause, item, key) {
  if (pause.told.has(key)) return;
  pause.told.add(key);
  try { await gh.comment(cfg, item.number, usageLimitWait(pause.until)); } catch (e) { log(`#${issueOf(item)} could not say it waits: ${e.message}`); }
}

/**
 * @typedef {{ item?: number }} RunTag the issue or pull request that runs, on the run's promise
 * @typedef {(item: Item, stage: string, port: number) => Promise<{ outcome: string, detail?: string, limit?: { type: string | null, resetsAt: number | null } }>} RunItem
 * One target's part of the loop, built once: its settings, its bot's gh, its workspace, its runs keyed by issue.
 * classify stands in for the real one in tests. halted: true once a fatal error halted this target, which then starts nothing more.
 * @typedef {{ gh: Partial<Gh>, cfg: Config, ws?: Partial<Ws>, log?: (msg: string) => void, classify?: Function, runItem: RunItem, halted?: () => boolean,
 *   running: Map<number, Promise<unknown> & RunTag> }} Bundle
 * What every target shares: maxParallel (read on each poll, as the cockpit may change it), the factory's own log,
 * the clock, the plan lookup and the stop. onError gets an error out of one target's poll; left out, tickTargets throws it.
 * @typedef {{ maxParallel: () => number, factoryLog?: (msg: string) => void, stopping?: () => boolean, now?: () => number,
 *   planUsage?: () => Promise<unknown>, onError?: (bundle: any, error: Error) => void }} Shared
 */

/**
 * One poll for one target: lists its labelled items, leaves those of other factories alone (lib/routing.mjs),
 * parks what may not run, and turns auto-merge off on its pull requests whose CI failed, and parks them.
 * Calls gh. Notes in state which issues wait and which are another factory's, under key(n).
 * @param {Shared & Bundle} deps
 * @param {(n: number) => number | string} key
 * @param {LoopState} state
 * @param {{ waited: Set<number | string>, others: Set<number | string> }} before what state held after the last poll
 * @returns {Promise<{ item: Item, stage: string, slot: number }[]>} what may start, best first: highest priority,
 *   then lowest effort, then oldest; none when the list failed
 */
async function readyToRun(deps, key, state, before) {
  const { gh, cfg, running, log = () => {} } = deps;
  let items;
  try { items = await gh.listCandidates(cfg); } catch (e) { log(`could not list issues: ${e.message}`); return []; }
  // The factory's own pull requests that conflict get a merge without a label; labelled ones go by their label.
  let pulls = [];
  try { pulls = await gh.listPullRequests(cfg); } catch (e) { log(`could not list pull requests: ${e.message}`); }
  // Issues may wait for others; without this list every issue they wait for counts as open.
  let openIssues = null;
  try { openIssues = await gh.openIssueNumbers(cfg); } catch (e) { log(`could not list open issues: ${e.message}`); }
  const labels = itemLabels({ cfg, gh, log });
  // The factory's own pull requests on auto-merge whose CI failed: labelled, auto-merge off, so nothing merges unread,
  // then a comment (labels.parkCiFailed says in which order, and why). A failed label or auto-merge off is tried again
  // on the next poll; adding a label that is already on changes nothing. A running issue is left for a later poll.
  const parked = new Set(); // tried this poll, whether or not it worked: none of them runs on this poll
  for (const pr of pulls.filter((i) => ciFailed(i, cfg) && !running.has(issueOf(i)))) {
    parked.add(pr.number);
    const comment = ciFailedComment(pr.url, pr.ci.failedUrl, cfg.states.needsHuman, cfg.triggers.review);
    if (await labels.parkCiFailed(pr, comment)) log(runEnded(issueOf(pr), null, 'parked', `CI failed on ${pr.url}; auto-merge is off`));
  }
  const labelled = new Set(items.map((i) => i.number));
  const labelledDecide = deps.classify ?? classify; // tests may stand in for it
  // A pull request parked above, or tried, is a human's now: no run on it this poll, labelled or not.
  const work = [...items.filter((i) => !parked.has(i.number)).map((item) => ({ item, decide: labelledDecide, fromLabel: true })),
    ...pulls.filter((i) => !labelled.has(i.number) && !parked.has(i.number)).map((item) => ({ item, decide: conflictToResolve, fromLabel: false }))];
  const ready = [];
  // Highest priority first, then lowest effort, then oldest, as ready.mjs lists them.
  const ordered = sortReady(work.map((w) => ({ ...w, number: w.item.number, priority: w.item.priority ?? null, effort: w.item.effort ?? null })));
  for (const { item, decide, fromLabel } of ordered) {
    const slot = issueOf(item); // a pull request shares its issue's worktree
    const tag = `#${slot}`; // and its issue's log tag; labels and comments still go to the item
    if (running.has(slot)) continue;
    // Only issues assigned to the bot, and pull requests it opened; conflictToResolve checks that itself.
    const other = fromLabel ? notOwn(item, cfg) : null;
    if (other) {
      state.others.add(key(item.number));
      if (!before.others.has(key(item.number))) log(`${tag} ${other.reason}`);
      continue;
    }
    const c = decide(item, cfg, openIssues);
    if (c.waitsFor) {
      state.waiting.add(key(item.number));
      if (!before.waited.has(key(item.number))) log(`${tag} ${c.reason}`);
    } else if (c.action === 'park') {
      // Label first: if it fails, the next poll tries again without a second comment, and it is not parked yet.
      if (await labels.parkPoll(item, didNotStart(c.reason, cfg.states.needsHuman))) log(runEnded(slot, null, 'parked', c.reason));
    } else if (c.action === 'run') ready.push({ item, stage: c.stage, slot });
  }
  return ready;
}

/**
 * One poll over every target at the same time (readyToRun), then starts what may run, up to shared.maxParallel runs
 * of all targets together. Free slots go in turns: among the targets whose best waiting item has the highest priority,
 * the one that started a run longest ago (never counts as longest ago); each target's own order stays priority,
 * effort, age. The last starts are kept in state.turns.
 * The runs go on in the background, in their bundle's `running`, under their issue's number. While a usage-limit wait
 * lasts (state.pause, from any target, see waitForReset) it starts no runs; runs already going keep going. Nor once
 * shared.stopping() is true (Ctrl-C, SIGTERM). A target whose list fails is logged and left for the next poll.
 * Limit: the turns need every target's queue, so nothing starts until every list has answered or failed. A slow list
 * delays the starts of all targets by its time, and a `gh` call that hangs stops every target from starting runs
 * until it ends; the lists themselves are asked at the same time, so a slow one does not slow the others' lists.
 * A halted target (bundle.halted) is not asked and starts nothing; its bundle stays in the list, so the keys stay the same.
 * @param {Shared} shared
 * @param {Bundle[]} bundles
 * @param {LoopState} [state] kept between polls; with several bundles, its issue keys name the target ("a #12")
 * @returns {Promise<{ target: string, item: number }[]>} the items started, in the order they started
 */
export async function tickTargets(shared, bundles, state = loopState()) {
  // With one target the keys stay plain issue numbers, as they always were.
  const keyOf = (/** @type {Bundle} */ b) => (bundles.length > 1 ? (n) => `${b.cfg.target} #${n}` : (n) => n);
  // Which issues were waiting on the last poll, so "waits for" is said once while they wait; and the labelled items
  // of another factory on the repo, or of none: said once while they stay labelled.
  const before = { waited: state.waiting, others: state.others ?? new Set() };
  state.waiting = new Set();
  state.others = new Set();
  const queues = await Promise.all(bundles.filter((b) => !b.halted?.()).map(async (b) => {
    try { return { b, list: await readyToRun({ ...shared, ...b }, keyOf(b), state, before) }; } catch (e) {
      if (!shared.onError) throw e;
      shared.onError(b, e);
      return { b, list: [] };
    }
  }));
  // A usage-limit wait: nothing starts until its reset; after it, the items that waited run as any other.
  if (state.pause && (shared.now ?? Date.now)() >= state.pause.until) state.pause = null;
  state.turns ??= { count: 0, last: new Map() };
  const { turns } = state;
  const runningCount = () => bundles.reduce((n, b) => n + b.running.size, 0);
  const started = [];
  while (!state.pause && !shared.stopping?.() && runningCount() < shared.maxParallel()) {
    // An issue and its pull request share a slot: the second waits for a later poll.
    for (const q of queues) while (q.list.length && q.b.running.has(q.list[0].slot)) q.list.shift();
    const waiting = queues.filter((q) => q.list.length && !q.b.halted?.()); // one may have halted while the lists were read
    if (!waiting.length) break;
    const best = Math.min(...waiting.map((q) => priorityRank(q.list[0].item.priority ?? null)));
    const lastStart = (q) => turns.last.get(q.b.cfg.target) ?? -1;
    // The sort keeps the bundles' order between targets that never started.
    const [next] = waiting.filter((q) => priorityRank(q.list[0].item.priority ?? null) === best).sort((x, y) => lastStart(x) - lastStart(y));
    const { item, stage, slot } = /** @type {{ item: Item, stage: string, slot: number }} */ (next.list.shift());
    startRun({ ...shared, ...next.b }, item, stage, slot, keyOf(next.b)(item.number), state);
    turns.last.set(next.b.cfg.target, ++turns.count);
    started.push({ target: next.b.cfg.target, item: item.number });
  }
  return started;
}

// Starts one run in the background, under its issue's slot in deps.running; it frees the slot when it ends.
/** @param {Shared & Bundle} deps @param {Item} item @param {string} stage @param {number} slot @param {number | string} key @param {LoopState} state */
function startRun(deps, item, stage, slot, key, state) {
  const { running, log = () => {} } = deps;
  log(runStarted(slot, stage, { pr: item.kind === 'pr' ? item.number : null, title: shortTitle(item.title) }));
  const p = Promise.resolve()
    .then(() => freePort())
    .then((port) => deps.runItem(item, stage, port))
    .then((r) => {
      log(runEnded(slot, stage, r.outcome, r.detail ? indented(String(r.detail)) : undefined));
      return r.limit ? waitForReset(deps, item, key, r.limit, state) : undefined;
    })
    .catch((e) => log(runEnded(slot, stage, 'crashed', e.message)))
    .finally(() => running.delete(slot));
  running.set(slot, Object.assign(p, { item: item.number })); // the item too: a pull request runs under its issue's slot
}

/**
 * Stops the session of one running run (the footer's `k`).
 * @param {{ cfg: Config, running: Map<number, unknown>, board: { stop: (issue: number) => boolean } }[]} bundles
 * @param {number} issue
 * @param {string} [target] left out: the one target that runs this issue
 * @returns {boolean | string[]} false when there is no such session; when no target was named and several run the issue,
 *   their names, and nothing is stopped
 */
export function stopRun(bundles, issue, target) {
  const having = bundles.filter((b) => b.running.has(issue) && (target === undefined || b.cfg.target === target));
  if (having.length > 1) return having.map((b) => b.cfg.target);
  return having.length === 1 && having[0].board.stop(issue);
}

/**
 * One poll for one target (tickTargets with a single bundle): parks what may not run and starts what may,
 * up to cfg.maxParallel: highest priority first, then lowest effort, then oldest.
 * @param {Omit<Shared, 'maxParallel'> & Omit<Bundle, 'running'>} deps
 * @param {Map<number, Promise<unknown> & RunTag>} running keyed by issue; `item` is the issue or pull request that runs
 * @param {LoopState} [state] state.waiting is the issues that waited on the last poll, kept between polls
 * @returns {Promise<number[]>} the items started
 */
export async function tick(deps, running, state = loopState()) {
  const started = await tickTargets({ ...deps, maxParallel: () => deps.cfg.maxParallel }, [{ ...deps, running }], state);
  return started.map((s) => s.item);
}

/**
 * @param {{ gh: Partial<Gh>, ws: Partial<Ws>, cfg: Config, log?: (msg: string) => void }} deps
 * @param {Map<number, unknown>} running
 */
export async function cleanup({ gh, ws, cfg, log = () => {} }, running) {
  for (const n of await ws.listWorktrees()) {
    if (running.has(n)) continue;
    try { if (await gh.isFinished(cfg, n)) { await ws.removeWorktree(n); log(worktreeRemoved(n)); } }
    catch (e) { log(`#${n} cleanup failed: ${e.message}`); }
  }
}

/**
 * Says on each recently merged factory pull request the factory handed to auto-merge that GitHub merged it:
 * one comment each. The pull request's comments are the only record, so a restart posts nothing twice.
 * Calls gh; a failed call is logged and tried again on the next poll, never thrown.
 * @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void }} deps
 */
export async function reportMerged({ gh, cfg, log = () => {} }) {
  let prs;
  try { prs = await gh.listMergedPullRequests(cfg); } catch (e) { log(`could not list merged pull requests: ${e.message}`); return; }
  for (const pr of prs) {
    const n = issueOfBranch(pr.headRef);
    if (pr.cross || n === null || !thread(pr.comments, cfg).awaitsMergedComment()) continue;
    const body = mergedByAutoMerge(pr.mergeCommit ?? '', pr.mergedAt);
    try { await gh.comment(cfg, pr.number, body); } catch (e) { log(`#${n} could not say it merged: ${e.message}`); continue; }
    log(`#${n} merged by auto-merge as ${String(pr.mergeCommit ?? '').slice(0, 7)}`);
  }
}

/**
 * Takes agent:needs-human off closed issues and pull requests: once closed, however, they need nothing from the owner.
 * Items the factory is running are left alone, a pull request too, though `running` keeps it under its issue's number.
 * Calls gh; a failed call is logged and tried again on the next poll, never thrown.
 * @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void }} deps
 * @param {Map<number, unknown>} running as tick keeps it
 */
export async function clearClosedStops({ gh, cfg, log = () => {} }, running) {
  const label = cfg.states.needsHuman;
  let numbers;
  try { numbers = await gh.closedWithLabel(cfg, label); } catch (e) { log(`could not list closed items with ${label}: ${e.message}`); return; }
  const labels = itemLabels({ cfg, gh, log });
  const busy = new Set([...running.keys(), ...[...running.values()].map((r) => /** @type {{ item?: number }} */ (r)?.item)]);
  for (const n of numbers) {
    if (busy.has(n)) continue;
    await labels.clearStop(n);
  }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// The pid in a lock file, when that process is still running; otherwise null.
export function lockHolder(file) {
  let pid;
  try { pid = Number(readFileSync(file, 'utf8').trim()); } catch { return null; }
  return pid && alive(pid) ? pid : null;
}

/**
 * Throws when a running process holds the lock file. A missing lock, or a stale one, is fine.
 * @param {string} file
 */
export function checkLock(file) {
  const pid = lockHolder(file);
  if (pid) throw new Error(`already running (pid ${pid}). If that process is not the factory, delete ${file} and start again.`);
}

export function acquireLock(file) {
  try { writeFileSync(file, String(process.pid), { flag: 'wx' }); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    checkLock(file);
    writeFileSync(file, String(process.pid)); // stale lock from a dead process
  }
  return () => rmSync(file, { force: true });
}

// When gh's active account is not the owner but gh also holds a login for the owner, the factory's gh calls use the
// owner's token (GH_TOKEN), which no agent, setup or check run is given. A GH_TOKEN already set stays. Not with a bot:
// GH_TOKEN goes before the bot's gh folder, so every call meant as the bot would go out as the owner. preflight then
// checks that gh answers as the owner (and the bot's folder as the bot).
/**
 * @param {{ run: Function, gh: Partial<Gh>, cfg: Config, env?: Record<string, string | undefined> }} deps
 * @returns {Promise<boolean>} whether the owner's token was taken
 */
export async function useOwnerAccount({ run, gh, cfg, env = process.env }) {
  if (env.GH_TOKEN || cfg.botGhDir) return false;
  if (same(await gh.authenticatedLogin(), cfg.owner)) return false;
  const r = await run('gh', ['auth', 'token', '--hostname', 'github.com', '--user', cfg.owner]);
  if (r.code !== 0 || !r.stdout.trim()) return false;
  env.GH_TOKEN = r.stdout.trim();
  return true;
}

// The identity every commit for a target gets: git's, in the factory's own clone of that target. Throws when git
// has none there, before any agent could start a commit that git would refuse.
/**
 * @param {{ ws: { resolveIdentity: () => Promise<Record<string, string>> }, cfg: Config }} deps
 * @returns {Promise<Record<string, string>>}
 */
export async function gitIdentity({ ws, cfg }) {
  const id = await ws.resolveIdentity();
  if (!id.GIT_AUTHOR_NAME || !id.GIT_AUTHOR_EMAIL)
    throw new Error(`git has no identity for ${cfg.repo}: set user.name and user.email, globally or for its remote (see "Getting started" in the README).`);
  return id;
}

// Refuses to start unless agents can be contained and GitHub writes go out as the right accounts.
// On Windows there is no bwrap, and none is needed: the factory's own account is the boundary (ADR 0014).
/**
 * @param {{ run: Function, gh: Partial<Gh>, ownerGh?: Partial<Gh>, cfg: Config, platform?: NodeJS.Platform }} deps `gh` is the factory's (the bot's,
 *   when one is set); `ownerGh` the person's own login, checked only when the settings name a bot folder
 * @returns {Promise<void>} throws when bwrap (not on Windows) or claude cannot start, on Windows when the account is an
 *   administrator, the person's gh is not the owner, or the bot folder's gh is not the bot
 */
export async function preflight({ run, gh, ownerGh, cfg, platform = process.platform }) {
  // On Windows the account is the boundary, so it must be the factory's own standard account. An administrator's
  // reaches everything on the machine, and the token lists the Administrators group (S-1-5-32-544) even unelevated.
  if (platform === 'win32') {
    // On PATH, as every program the factory starts. Git's usr\bin has a whoami of its own that knows no /groups:
    // first on PATH, it fails, and so does the start.
    const groups = await run('whoami', ['/groups', '/fo', 'csv', '/nh']);
    if (groups.code !== 0) throw new Error(`cannot read this account's groups (\`whoami /groups\` failed; is Windows' own whoami first on PATH?): ${(groups.stderr || groups.stdout).trim().slice(0, 300)}`);
    if (groups.stdout.includes('"S-1-5-32-544"')) throw new Error('the factory runs as an administrator. On Windows it must run as a standard account of its own, which is its boundary (see docs/adr/0014).');
  }
  if (platform !== 'win32' && (await run('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'])).code !== 0)
    throw new Error('the sandbox cannot start (`bwrap --ro-bind / / --dev /dev --unshare-net true` failed), so agents would run uncontained. See "Getting started" in the README.');
  if ((await run('claude', ['--version'])).code !== 0) throw new Error('the claude CLI is not available.');
  const wrongOwner = (login) => new Error(`gh is logged in as ${login}, not ${cfg.owner}. Set your GitHub login as owner in local.mjs (see "Getting started" in the README).`);
  if (!cfg.botGhDir) {
    const login = await gh.authenticatedLogin();
    if (!same(login, cfg.owner)) throw wrongOwner(login);
    return;
  }
  const bot = botOf(cfg);
  const logIn = `Log in as the bot with \`GH_CONFIG_DIR=${cfg.botGhDir} gh auth login\`, or set bot in local.mjs (see "Getting started" in the README).`;
  // gh fails when the bot folder is not logged in yet, but also when the network or gh itself fails: keep its reason.
  let login;
  try { login = await gh.authenticatedLogin(); } catch (e) {
    throw new Error(`the factory's gh could not tell which login it has, so it may not be logged in as ${bot}: ${e.message}. ${logIn}`);
  }
  if (!same(login, bot)) throw new Error(`the factory's gh is logged in as ${login || 'nobody'}, not ${bot}. ${logIn}`);
  const person = await (ownerGh ?? gh).authenticatedLogin();
  if (!same(person, cfg.owner)) throw wrongOwner(person);
}
