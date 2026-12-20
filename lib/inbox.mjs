// The cockpit's inbox: what waits for the owner, as one answer for the page. Pure: no I/O.
import { inboxOf, stopOf } from './stops.mjs';
import { readiness, sortReady, BACKLOG } from './ready.mjs';
import { classify } from './eligibility.mjs';
import { issueOf } from './names.mjs';
import { isOwn } from './routing.mjs';
import { reasons } from './comments.mjs';
import { thread, stopLabel, stoppedStage, isRework, scoresOf, shaOf, blockersOf, filesOf, isDraftStop, isBeforeSetupStop, reasonOf } from './thread.mjs';

/** @typedef {import('./cockpit-types.mjs').TargetInbox} Inbox */
/** @typedef {import('./cockpit-types.mjs').Stopped} Stopped */
/** @typedef {import('./cockpit-types.mjs').Queued} Queued */
/** @import { Config } from './settings.mjs' */

/**
 * Everything that waits for the owner: stopped items, open issues ready to approve, the backlog, and setup approvals,
 * each only the factory's own (lib/routing.mjs);
 * and the queue: the labelled items the loop would start or that wait for other issues, in the order the loop takes them.
 * @param {{ candidates: { number: number, kind: string, title: string, body: string, labels: string[], headRef: string | null,
 *   comments: { author: string, body: string, at: string }[] }[],
 *   openIssues: { number: number, title: string, url: string, body: string, labels: string[], priority: string | null,
 *   effort: string | null, blockedBy: { number: number, repo: string, open: boolean }[], subIssues: { total: number, completed: number },
 *   pullRequests: { number: number, open: boolean }[], assignees?: string[] }[], cfg: Config, exists?: (path: string) => boolean }} args
 *   what `gh.listCandidates` and `gh.listOpenIssues` give; `exists` tells whether a worktree folder exists (none do when left out)
 * @returns {Inbox} a setup entry stays in `stopped` too; `queued` leaves out nothing that runs now, the page does that;
 *   `open` is the numbers of all open issues
 */
export function inbox({ candidates, openIssues, cfg, exists = () => false }) {
  const byNumber = new Map(candidates.map((c) => [c.number, c]));
  /** @type {Stopped[]} */
  const stopped = inboxOf(candidates, cfg, exists).map((entry) => {
    // inboxOf only gives back candidates, so the entry's item is always there.
    const { comments } = /** @type {(typeof candidates)[number]} */ (byNumber.get(entry.number));
    const label = entry.stop === null ? null : stopLabel(entry.stop);
    return {
      ...entry, label, at: stopOf(comments, cfg).at, stage: entry.stop === null ? null : stoppedStage(entry.stop),
      ...scoresOf(entry.stop ?? ''), blockers: blockersOf(entry.stop ?? ''),
      reworks: thread(comments, cfg).factory.filter((c) => isRework(c.body)).length,
      draft: isDraftStop(entry.stop ?? ''), ...reasonOf(entry.stop),
      // That stop asks for a decision: what to decide on is in the write-up.
      writeup: label === reasons.needsDecision.label ? thread(comments, cfg).lastWriteup() : null,
    };
  });
  // A labelled entry always has its stop text.
  const setup = stopped.filter((s) => isBeforeSetupStop(s.stop ?? ''))
    .map((s) => ({ ...s, sha: shaOf(/** @type {string} */ (s.stop)), files: filesOf(/** @type {string} */ (s.stop)) }));
  const open = openIssues.map((i) => i.number);
  /** @param {typeof openIssues} issues */
  const card = (issues) => sortReady(issues
    .map((i) => ({ number: i.number, title: i.title, url: i.url, priority: i.priority, effort: i.effort, body: i.body })));
  // Only the factory's own issues (lib/routing.mjs): another factory's, or nobody's, would never run once approved here.
  const own = openIssues.filter((i) => isOwn({ kind: 'issue', assignees: i.assignees }, cfg));
  const ready = card(own.filter((i) => readiness(i, /** @type {Config & { repo: string }} */ (cfg), open) === null));
  const backlog = card(own.filter((i) => i.labels.includes(BACKLOG)));
  return { stopped, ready, backlog, setup, queued: queuedOf(candidates, cfg, open, openIssues), open };
}

/**
 * The factory's own labelled items (lib/routing.mjs) the loop would start, or that wait for other issues: highest priority first, then lowest effort,
 * then oldest, as the loop takes them. `slot` is the issue whose worktree the item runs in, as in the loop.
 * @param {any[]} candidates what `gh.listCandidates` gives
 * @param {Config} cfg
 * @param {number[]} open the numbers of the open issues
 * @param {{ number: number, url: string }[]} openIssues where an issue's url comes from
 * @returns {Queued[]}
 */
function queuedOf(candidates, cfg, open, openIssues) {
  const urls = new Map(openIssues.map((i) => [i.number, i.url]));
  const queued = [];
  for (const item of candidates) {
    if (!isOwn(item, cfg)) continue;
    const c = classify(item, cfg, open);
    if (c.action !== 'run' && !c.waitsFor) continue;
    const url = item.url ?? (urls.get(item.number) || `https://github.com/${cfg.repo}/issues/${item.number}`);
    // Only an issue waits, and classify says no stage then: implement wins over explore, as in classify.
    const stage = c.stage ?? (item.labels.includes(cfg.triggers.implement) ? 'implement' : 'explore');
    queued.push({ number: item.number, title: item.title, url, stage, priority: item.priority ?? null, effort: item.effort ?? null,
      waitsFor: c.waitsFor ?? [], slot: issueOf(item) });
  }
  return sortReady(queued);
}
