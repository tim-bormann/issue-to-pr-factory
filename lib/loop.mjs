import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { win32 } from 'node:path';
import { classify } from './eligibility.mjs';
import { conflictToResolve, ciFailed } from './conflicts.mjs';
import { issueOf, issueOfBranch } from './names.mjs';
import { didNotStart, ciFailed as ciFailedComment, usageLimitWait, mergedByAutoMerge } from './comments.mjs';
import { thread } from './thread.mjs';
import { planLine } from './usage.mjs';
import { resetTime, waitLine, when } from './limit.mjs';
import { sortReady } from './ready.mjs';
import { check, indented, runEnded, runStarted, worktreeRemoved } from './log-lines.mjs';
import { itemLabels } from './labels.mjs';
/** @import { Config } from './settings.mjs' */
/** @import { Gh, Item } from './github.mjs' */
/** @import { Ws } from './workspace.mjs' */


// After a kill or crash, items are still marked in-progress with nobody behind
// them. The lock guarantees we are the only factory, so all of them are orphans.
/** @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void }} deps */
export async function recover({ gh, cfg, log = () => {} }) {
  const orphans = (await gh.listCandidates(cfg)).filter((i) => i.labels.includes(cfg.states.inProgress));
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
 * The loop's own state, kept between polls: the usage-limit wait (see waitForReset) and the issues that waited on
 * the last poll. factory.mjs owns one and passes it to tick, pollLine and waitForReset.
 * @typedef {{ pause: { until: number, told: Set<number> } | null, waiting: Set<number> }} LoopState
 * @returns {LoopState}
 */
export const loopState = () => ({ pause: null, waiting: new Set() });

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
 * @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void, now?: () => number, planUsage?: () => Promise<unknown> }} deps
 * @param {Item} item
 * @param {{ type: string | null, resetsAt: number | null }} limit
 * @param {LoopState} state
 */
async function waitForReset(deps, item, limit, state) {
  const { log = () => {}, now = Date.now } = deps;
  const own = typeof limit.resetsAt === 'number' && limit.resetsAt > now();
  const plan = own ? null : await Promise.resolve().then(() => deps.planUsage?.()).catch(() => null);
  const until = resetTime(limit, /** @type {any} */ (plan), now());
  const current = state.pause && now() < state.pause.until ? state.pause : null;
  // A new wait, or a later reset than the one already said: either way, news. Items already told are not told again.
  if (!current || until > current.until) {
    state.pause = { until, told: current?.told ?? new Set() };
    log(waitLine(until));
  }
  await tell(deps, state.pause, item);
}

// The comment on one waiting item, once per wait.
/** @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void }} deps @param {{ until: number, told: Set<number> }} pause @param {Item} item */
async function tell({ gh, cfg, log = () => {} }, pause, item) {
  if (pause.told.has(item.number)) return;
  pause.told.add(item.number);
  try { await gh.comment(cfg, item.number, usageLimitWait(pause.until)); } catch (e) { log(`#${issueOf(item)} could not say it waits: ${e.message}`); }
}

/**
 * One poll: lists the labelled items, parks what may not run and starts what may, up to cfg.maxParallel:
 * highest priority first, then lowest effort, then oldest.
 * It also turns auto-merge off on the factory's pull requests whose CI failed, and parks them.
 * Calls gh; the runs it starts go on in the background, in `running`. While a usage-limit wait lasts (state.pause,
 * see waitForReset) it starts no runs; runs already going keep going. Nor once deps.stopping() is true (Ctrl-C, SIGTERM).
 * @param {{ gh: Partial<Gh>, cfg: Config, log?: (msg: string) => void, classify?: Function, stopping?: () => boolean,
 *   now?: () => number, planUsage?: () => Promise<unknown>,
 *   runItem: (item: Item, stage: string, port: number) => Promise<{ outcome: string, detail?: string, limit?: { type: string | null, resetsAt: number | null } }> }} deps
 *   classify stands in for the real one in tests
 * @param {Map<number, Promise<unknown> & { item?: number }>} running keyed by issue; `item` is the issue or pull request that runs
 * @param {LoopState} [state] state.waiting is the issues that waited on the last poll, kept between polls
 * @returns {Promise<number[]>} the items started
 */
export async function tick(deps, running, state = loopState()) {
  const { gh, cfg, log = () => {} } = deps;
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
  const work = [...items.filter((i) => !parked.has(i.number)).map((item) => ({ item, decide: labelledDecide })),
    ...pulls.filter((i) => !labelled.has(i.number) && !parked.has(i.number)).map((item) => ({ item, decide: conflictToResolve }))];
  const started = [];
  // A usage-limit wait: nothing starts until its reset; after it, the items that waited run as any other.
  if (state.pause && (deps.now ?? Date.now)() >= state.pause.until) state.pause = null;
  const paused = Boolean(state.pause);
  // Which issues were waiting on the last poll, so "waits for" is said once while they wait.
  const waitedBefore = state.waiting;
  state.waiting = new Set();
  // Highest priority first, then lowest effort, then oldest, as ready.mjs lists them.
  const ordered = sortReady(work.map((w) => ({ ...w, number: w.item.number, priority: w.item.priority ?? null, effort: w.item.effort ?? null })));
  for (const { item, decide } of ordered) {
    const slot = issueOf(item); // a pull request shares its issue's worktree
    const tag = `#${slot}`; // and its issue's log tag; labels and comments still go to the item
    if (running.has(slot)) continue;
    const c = decide(item, cfg, openIssues);
    if (c.waitsFor) {
      state.waiting.add(item.number);
      if (!waitedBefore.has(item.number)) log(`${tag} ${c.reason}`);
    } else if (c.action === 'park') {
      // Label first: if it fails, the next poll tries again without a second comment, and it is not parked yet.
      if (await labels.parkPoll(item, didNotStart(c.reason, cfg.states.needsHuman))) log(runEnded(slot, null, 'parked', c.reason));
    } else if (c.action === 'run' && !paused && !deps.stopping?.() && running.size < cfg.maxParallel) {
      const title = shortTitle(item.title);
      log(runStarted(slot, c.stage, { pr: item.kind === 'pr' ? item.number : null, title }));
      const p = Promise.resolve()
        .then(() => freePort())
        .then((port) => deps.runItem(item, c.stage, port))
        .then((r) => {
          log(runEnded(slot, c.stage, r.outcome, r.detail ? indented(String(r.detail)) : undefined));
          return r.limit ? waitForReset(deps, item, r.limit, state) : undefined;
        })
        .catch((e) => log(runEnded(slot, c.stage, 'crashed', e.message)))
        .finally(() => running.delete(slot));
      running.set(slot, Object.assign(p, { item: item.number })); // the item too: a pull request runs under its issue's slot
      started.push(item.number);
    }
  }
  return started;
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
    if (pr.cross || n === null || !thread(pr.comments, cfg.owner).awaitsMergedComment()) continue;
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

export function acquireLock(file) {
  try { writeFileSync(file, String(process.pid), { flag: 'wx' }); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = lockHolder(file);
    if (pid) throw new Error(`already running (pid ${pid}). If that process is not the factory, delete ${file} and start again.`);
    writeFileSync(file, String(process.pid)); // stale lock from a dead process
  }
  return () => rmSync(file, { force: true });
}

// A target may name its own owner (targets/<name>.mjs). When gh's active account is another one that gh also holds a
// login for, this factory's gh calls use the owner's token (GH_TOKEN), which no agent, setup or check run is given.
// A GH_TOKEN already set stays. preflight then checks that gh answers as the owner.
/**
 * @param {{ run: Function, gh: Partial<Gh>, cfg: Config, env?: Record<string, string | undefined> }} deps
 * @returns {Promise<boolean>} whether the owner's token was taken
 */
export async function useOwnerAccount({ run, gh, cfg, env = process.env }) {
  if (env.GH_TOKEN) return false;
  if ((await gh.authenticatedLogin()).toLowerCase() === cfg.owner.toLowerCase()) return false;
  const r = await run('gh', ['auth', 'token', '--hostname', 'github.com', '--user', cfg.owner]);
  if (r.code !== 0 || !r.stdout.trim()) return false;
  env.GH_TOKEN = r.stdout.trim();
  return true;
}

// The identity every commit of this factory gets: git's, in the factory's own clone of the target. Throws when git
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

// Refuses to start unless agents can be contained and GitHub writes are the owner's.
// On Windows there is no bwrap, and none is needed: the factory's own account is the boundary (ADR 0013).
/**
 * @param {{ run: Function, gh: Partial<Gh>, cfg: Config, platform?: NodeJS.Platform }} deps
 * @returns {Promise<void>} throws when bwrap (not on Windows) or claude cannot start, on Windows when the account is an administrator,
 *   or when gh is not logged in as the owner
 */
export async function preflight({ run, gh, cfg, platform = process.platform }) {
  // On Windows the account is the boundary, so it must be the factory's own standard account. An administrator's
  // reaches everything on the machine, and the token lists the Administrators group (S-1-5-32-544) even unelevated.
  if (platform === 'win32') {
    // By its full path: Git's usr\bin, often early in PATH, has a whoami of its own that knows no /groups.
    const groups = await run(win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh']);
    if (groups.code !== 0) throw new Error(`cannot read this account's groups (\`whoami /groups\` failed: ${(groups.stderr || groups.stdout).trim().slice(0, 300)}).`);
    if (groups.stdout.includes('"S-1-5-32-544"')) throw new Error('the factory runs as an administrator. On Windows it must run as a standard account of its own, which is its boundary (see docs/adr/0013).');
  }
  if (platform !== 'win32' && (await run('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'])).code !== 0)
    throw new Error('the sandbox cannot start (`bwrap --ro-bind / / --dev /dev --unshare-net true` failed), so agents would run uncontained. See "Getting started" in the README.');
  if ((await run('claude', ['--version'])).code !== 0) throw new Error('the claude CLI is not available.');
  const login = await gh.authenticatedLogin();
  if (login.toLowerCase() !== cfg.owner.toLowerCase()) throw new Error(`gh is logged in as ${login}, not ${cfg.owner}. Set your GitHub login as owner in local.mjs (see "Getting started" in the README).`);
}
