import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sourceLines } from './sources.mjs';
import { promptInput } from './eligibility.mjs';
import * as say from './comments.mjs';
import { thread } from './thread.mjs';
import { worktreeFor } from './names.mjs';
import { verifyBranch } from './verify.mjs';
import { protectedPathViolations } from './brakes.mjs';
import { autoMergeRefusal } from './auto-merge.mjs';
import { schemas } from './prompts.mjs';
import { issueTotals } from './sessions.mjs';
import { when } from './limit.mjs';
import * as prBody from './pr-body.mjs';
import { list, agentText } from './text.mjs';
import { itemLabels } from './labels.mjs';
import { AUTO_MERGE_RESULTS } from './log-lines.mjs';
import { openRun, Park, park, UsageLimit, testsThatChange, factoryStep, folded, timed, safe } from './run.mjs';
/** @import { Config } from './settings.mjs' */
/** @import { Gh, Item } from './github.mjs' */
/** @import { Ws } from './workspace.mjs' */
/** @import { Board } from './runs.mjs' */


/**
 * What a run needs from the factory. gh: the methods the stages and lib/run.mjs call, so a fake that lacks one fails the typecheck.
 * @typedef {{ cfg: Config, gh: StageGh, ws: Ws, runAgent: Function, runSetup: Function, runChecks: Function,
 *   runTestFiles?: Function, log?: (msg: string) => void, factoryCommit?: string, root?: string, planUsage?: () => Promise<unknown>,
 *   checkSlots?: <T>(fn: () => Promise<T>, onWait?: () => void) => Promise<T>, sleep?: (ms: number) => Promise<unknown>,
 *   board?: Board, downloadImage?: (link: string) => Promise<Uint8Array> }} Deps
 *   board: each run from its start until it ends (lib/runs.mjs), so a fatal error can halt them all; unset, each run makes its own
 *   downloadImage: fetches one image attached to an issue (lib/images.mjs); unset, the prompt keeps the links as they are
 *   sleep: waits between tries of a push GitHub failed on its side; unset, a setTimeout promise
 *   checkSlots: lets only cfg.maxParallelChecks check runs go at once across the factory's runs (lib/slots.mjs); unset, they never wait
 */

/**
 * The gh calls of a run.
 * @typedef {Pick<Gh, 'addLabel' | 'removeLabel' | 'comment' | 'findPullRequest' | 'openPullRequest' | 'updatePullRequestBody'
 *   | 'pullRequestBody' | 'pullRequestSize' | 'setDraft' | 'autoMerge' | 'disableAutoMerge'>} StageGh
 */

/**
 * A sha256 of what the gate reads about an issue: its title, body, the owner's comments and the explore write-up.
 * The base commit is not part of it. Equal keys mean a passing gate on the issue can be reused.
 * @param {Item} item
 * @param {Pick<Config, 'owner'>} cfg
 * @returns {string} hex digest
 */
export function gateKey(item, cfg) {
  const { title, body, comments } = promptInput(item, cfg);
  const writeup = thread(item.comments ?? [], cfg.owner).lastWriteup();
  return createHash('sha256').update(JSON.stringify({ title, body, comments, writeup })).digest('hex');
}

// The model for the first implement session. A cheaper one only drafts simple issues away from
// protected files, and never after a stop. Review and every fix stay on cfg.model.
/** @param {Pick<Config, 'model' | 'simpleModel'> & Partial<Config>} cfg */
export function implementModel(gate, cfg, { lastStop = '' } = {}) {
  const simple = cfg.simpleModel && gate.difficulty === 'simple' && !lastStop
    && !protectedPathViolations((gate.files ?? []).map((path) => ({ status: 'M', path })), cfg).length;
  return simple ? cfg.simpleModel : cfg.model;
}

// Whether the gate's answer lets a run go on: { go: true, model } for the first draft, or { go: false, reason }.
// Any contradiction, a claim the code shows is wrong or a score of 1 means something would be guessed,
// whatever the confidence. Unclear claims do not stop it. An older gate's answer has no lists and no scores.
/** @param {Pick<Config, 'model' | 'simpleModel' | 'confidenceThreshold'> & Partial<Config>} cfg */
export function gateDecision(gate, cfg, { lastStop = '' } = {}) {
  const contradictions = safe(gate.contradictions), missing = safe(gate.missing);
  const wrongClaims = (gate.claims ?? []).filter((c) => c.verdict === 'wrong')
    .map((c) => `${agentText(c.claim)}: ${agentText(c.evidence)}`);
  const lowScore = gate.scores && [gate.scores.clarity, gate.scores.size, gate.scores.checkable].includes(1);
  if (gate.confidence < cfg.confidenceThreshold || contradictions.length || wrongClaims.length || lowScore) {
    const questions = say.gateQuestions(gate.questions); // an older gate's plain strings keep their bulleted list
    return { go: false, reason: say.reasons.notClear(gate.confidence, cfg.confidenceThreshold, questions.text,
      list(contradictions), list(missing), gate.scores, questions.coded, list(wrongClaims)) };
  }
  return { go: true, model: implementModel(gate, cfg, { lastStop }) };
}

// Why the last run stopped: the newest factory park comment that is not older than the last push,
// which is the newest factory comment that is not a stop (lib/thread.mjs).
/** @type {(item: Pick<Item, 'comments'> & Partial<Item>, cfg: Pick<Config, 'owner'> & Partial<Config>) => string} */
export const lastStopReason = (item, cfg) => thread(item.comments, cfg.owner).lastStop();

// For the code-changing sessions, after a run kept what a stopped run left (keepLeftovers).
// Named by sha, not as the newest commit: the base merge, or a resolved conflict, may come after it.
const keptNote = (sha) => `Commit ${sha.slice(0, 7)} is unfinished work from a stopped run that the factory committed as it was. Check it and finish it; do not trust it.`;

// A pull request left a draft: a stop on GitHub as any park, but the run is done; the terminal shows the link and why.
class Draft extends Park {
  constructor(reason, url, flags) { super(reason); this.url = url; this.flags = flags; }
}
const parkDraft = (reason, url, flags) => { throw new Draft(reason, url, flags); };
// A run the factory parked after a fatal error (board.halt) that still got as far as its result (a push, a pull request):
// it records no success on GitHub (no done label, no auto-merge, the trigger stays except implement's), since the park stands.
class Pushed extends Park {
  constructor(detail) { super('the factory parked it after a fatal error'); this.detail = detail; }
}
/** Throws Pushed with the run's result when the factory parked the run (board.halt); call it before a stage records success. */
const stopIfParked = (run, detail) => { if (run.parked()) throw new Pushed(detail); };
// What every session of this issue used so far, over all runs, from its log folder (lib/sessions.mjs). Null when there are no logs.
// A local run has no cost: the footer shows the token counts instead.
/** @param {string} dir @param {Config} cfg */
function agentUse(dir, cfg) {
  const t = issueTotals(dir);
  return t && { ...t, local: Boolean(cfg.localRun) };
}
// The facts the pull request's footer is built from (lib/pr-body.mjs).
/** @param {{ cfg: Config, factoryCommit?: string }} run */
const footerFacts = ({ cfg, factoryCommit }, issueNumber, confidence, logs, { model, difficulty }) => ({
  factory: factoryCommit, model: cfg.model, gateModel: cfg.gateModel, implementModel: model, difficulty, confidence,
  use: agentUse(logs, cfg), logs: `runs/${cfg.target}/logs/${worktreeFor(issueNumber)}/`,
});

/**
 * Runs one stage for one item: sessions, checks, push, labels and comments on GitHub.
 * A session that hit the Claude plan's usage limit ends the run with `limit` set (lib/limit.mjs) and no park:
 * no comment, no needs-human label, the trigger label stays.
 * @param {Item} item
 * @param {string} stage
 * @param {Deps} deps
 * @param {number} port
 * @returns {Promise<{ outcome: string, detail?: string, limit?: { type: string | null, resetsAt: number | null } }>}
 */
export async function runItem(item, stage, deps, port) {
  const { ws, cfg, log = () => {} } = deps;
  const run = openRun(item, stage, deps, port);
  const { target, issueNumber, p } = run;

  const labels = itemLabels(deps);
  await labels.start(target);
  let keepInProgress = false; // a stop whose needs-human label failed: in-progress keeps the item from running again
  // Recorded so that after a fatal error the factory can park this run itself (board.halt).
  run.handle = run.board.start(issueNumber, { target, stage });
  try {
    // The workspace checks the clone's config and .git link before each git command.
    run.dir = (await ws.ensureWorktree(issueNumber)).dir;
    // These stages start read-only, which a tree that is already dirty would fail, blaming the session.
    // implement, rework and merge keep what a stopped run left (a usage limit, Ctrl-C twice) as a commit,
    // which review, brakes and checks then judge with the rest. A rework judges from the last push, or else from before it (run.start).
    // explore only writes up and must not change the branch: it parks on any other uncommitted change.
    if (stage === 'review') run.start = await run.tree.head();
    const kept = stage !== 'explore' ? await run.tree.keepLeftovers() : null;
    if (kept) log(`#${issueNumber} kept uncommitted work from a stopped run as ${kept.slice(0, 7)}`);
    if ((stage === 'explore' || stage === 'implement') && !(await run.tree.isClean())) {
      // A base merge left half done (a merge session stopped at the usage limit) is undone; the conflict path below merges again.
      // Without a merge in progress git refuses the abort, and the tree is still dirty: it parks.
      await run.tree.abortMerge().catch(() => {});
      if (!(await run.tree.isClean())) park(say.reasons.worktreeDirty(p.worktree));
    }
    // A reused worktree may sit on an old base. Merge, never rebase: the branch may already be pushed.
    // review keeps the branch Dennis reviewed; merge does this itself.
    // A conflict is undone for now, so setup never runs on a half-merged tree, and resolved after setup.
    const conflict = (stage === 'explore' || stage === 'implement') && (await run.tree.mergeBase()) === 'conflict';
    if (conflict) await run.tree.abortMerge();
    // Setup has network. A branch an agent changed earlier could make it install packages of the agent's choosing.
    // Unless the owner approved setup for a commit with exactly these protected files (ADR 0007).
    const before = await verifyBranch(ws, cfg, run.dir, { before: 'setup', approvals: thread(item.comments ?? [], cfg.owner).setupApprovals() });
    // The park quotes protected paths the agent chose on an earlier run: made safe before it reaches GitHub.
    if (before.park) park(agentText(before.park));
    // The agents' sandbox has no network, so the factory installs dependencies first.
    factoryStep(log, issueNumber, 'setup');
    for (const line of sourceLines(cfg)) log(`#${issueNumber} ${line}`); // the way of each private source this run (ADR 0012)
    const setup = await timed(p.logs, 'setup', () => deps.runSetup(run.dir, cfg, port, run.gitDir), undefined, { stage }); // history reads the stage here
    if (!setup.ok) park(say.reasons.setupFailed(setup.failed, folded(setup.output), setup));
    if (stage !== 'explore') run.lastStop = [lastStopReason(item, cfg), kept && keptNote(kept)].filter(Boolean).join('\n\n');
    // As the merge stage does.
    if (conflict && (await run.tree.mergeBase()) === 'conflict') await resolveConflict(run);
    return await STAGES[stage](run);
  } catch (e) {
    // The trigger label stays and nothing is said here: the loop says it once per wait.
    if (e instanceof UsageLimit) return { outcome: 'stopped at the usage limit', limit: e.limit };
    const reason = e instanceof Park ? e.message : say.reasons.factoryError(e.message);
    // If the factory already parked this run after a fatal error, and said why, park posts nothing more on GitHub
    // and gives that park's answer.
    keepInProgress = await run.handle.park(async (label) => {
      const hasWork = run.dir && (await run.tree.againstBase({ local: true }).then((b) => b.messages()).catch(() => [])).length > 0;
      return say.stopped(stage, reason, label, hasWork ? p.branch : null, cfg.triggers.review, cfg.triggers.implement);
    });
    // An implement draft is a pull request: the trigger has done its job, as for a push the factory's park let through
    // (Pushed: the terminal shows the link). Any other stop keeps it, so removing needs-human tries again.
    if ((e instanceof Draft || e instanceof Pushed) && stage === 'implement' && !keepInProgress) await labels.dropTrigger(target, cfg.triggers.implement);
    if (e instanceof Draft) return { outcome: 'done', detail: draftDetail(e) };
    if (e instanceof Pushed) return { outcome: 'done', detail: `${e.detail}\n${e.message}: not marked done` };
    return { outcome: 'parked', detail: reason };
  } finally {
    run.handle.end();
    if (!keepInProgress) await labels.release(issueNumber, target);
  }
}

// What the terminal shows for a pull request left a draft.
const draftDetail = (e) => `${e.url}\ndraft: it changes files you should check:\n${list(e.flags)}`;

// The pull request a rework or merge runs on.
const prUrl = ({ item, target, cfg }) => item.url ?? `https://github.com/${cfg.repo}/pull/${target}`;

// A base merge stopped on a conflict: the merge session resolves it, git's own state decides, never the session's word.
async function resolveConflict(run) {
  const w = await run.session('merge', {}, schemas.work);
  if (!(await run.tree.mergeResolved())) run.park(say.reasons.mergeUnresolved(w.detail || w.summary));
}

// What the review after a check fix found, made safe: { findings, concerns }. Empty when it was clean or did not run.
const fixedReview = (fixed) => ({
  findings: fixed?.review?.verdict === 'findings' ? safe(fixed.review.findings) : [],
  concerns: safe(fixed?.review?.test_concerns),
});
/**
 * Folds the review answers of one implement run into one outcome.
 * A review after a check fix counts as a review after a fix; its findings start no further fix.
 * @param {{ first: any, afterFix?: any, afterCheckFix?: any }} answers the first review, the review after
 *   the fix (none when the first review started no fix) and the review after a check fix (none when none ran).
 * @returns {{ reviewed: 'clean' | 'clean after fix' | 'findings after fix' | null, findingsAfterFix: string[], concerns: string[] }}
 *   `reviewed` is what auto-merge judges; null when the first review had findings but started no fix.
 *   `concerns` are the test concerns, each listed once; each one makes the pull request a draft.
 *   All text is made safe for GitHub.
 */
export function reviewOutcome({ first, afterFix, afterCheckFix }) {
  const findingsAfterFix = [], concerns = [];
  const add = (list, items) => list.push(...items.filter((x) => !list.includes(x)));
  /** @type {'clean' | 'clean after fix' | 'findings after fix' | null} */
  let reviewed = first.verdict === 'clean' ? 'clean' : null;
  add(concerns, safe(first.test_concerns));
  if (afterFix) {
    reviewed = afterFix.verdict === 'clean' ? 'clean after fix' : 'findings after fix';
    if (afterFix.verdict === 'findings') add(findingsAfterFix, safe(afterFix.findings));
    add(concerns, safe(afterFix.test_concerns));
  }
  if (afterCheckFix) {
    const after = fixedReview({ review: afterCheckFix });
    if (after.findings.length) reviewed = 'findings after fix';
    else if (reviewed === 'clean') reviewed = 'clean after fix';
    add(findingsAfterFix, after.findings);
    add(concerns, after.concerns);
  }
  return { reviewed, findingsAfterFix, concerns };
}
// After a rework or merge whose checks passed only after a fix: says so on the pull request. Returns the review's
// test concerns as reasons for a draft.
async function postCheckFix(run, fixed) {
  if (!fixed) return [];
  const { findings, concerns } = fixedReview(fixed);
  await run.say(say.checksFixed(fixed.failed, findings));
  return concerns.map((c) => `test concern from the review: ${c}`);
}

// How review and merge end: the checks' violations draft the pull request and park the run, the test changes go
// into the body, and only an unparked run drops its trigger label and records success.
/** @param {Run} run @param {{ flags?: string[], fixed?: any, changes?: any[], draft: (list: string) => string, detail: string, trigger: string }} o */
async function finish(run, { flags = [], fixed = null, changes = [], draft, detail, trigger }) {
  const violations = [...flags, ...(await postCheckFix(run, fixed))];
  // The body as it is now: it may have been edited since the poll read it.
  if (changes.length) await run.updateBody(prBody.addTestChanges(await run.gh.pullRequestBody(run.cfg, run.target), changes));
  if (violations.length) {
    await run.setDraft();
    parkDraft(draft(list(violations)), prUrl(run), violations);
  }
  stopIfParked(run, detail);
  await run.unlabel(trigger);
  return { outcome: 'done', detail };
}

const MERGE_CALL_FAILED = 'not auto-merged: the merge call failed';
// Hands a non-draft implement pull request to GitHub's auto-merge when autoMergeRefusal
// (lib/auto-merge.mjs) finds no reason against it. Never parks. Returns what to add to the log line.
/** @param {Run} run */
async function autoMerge({ gh, cfg, say: tell }, pr, difficulty, reviewed, passWithout = []) {
  const no = (why) => `not auto-merged: ${why}`;
  const facts = { heldOutChecks: cfg.heldOutChecks, testFiles: cfg.testFiles, isDraft: pr.isDraft, passWithout, difficulty, reviewed };
  const before = autoMergeRefusal(facts);
  if (before) return no(before);
  let lines;
  try {
    const size = await gh.pullRequestSize(cfg, pr.number);
    lines = size.additions + size.deletions;
  } catch (e) { return no(`could not read its size: ${e.message}`); }
  const refusal = autoMergeRefusal({ ...facts, lines });
  if (refusal) return no(refusal);
  try {
    await gh.autoMerge(cfg, pr.number);
  } catch (e) {
    await tell(say.autoMergeFailed(pr.url, e.message));
    return MERGE_CALL_FAILED;
  }
  await tell(say.autoMerged(pr.url, { reviewed, lines }));
  await gh.comment(cfg, pr.number, say.autoMergedOnPull({ reviewed, lines }));
  return AUTO_MERGE_RESULTS.handed;
}

// A passing gate's answer, kept in the issue's log folder so a run on the same, unchanged issue
// (after the usage limit, Ctrl-C or a crash) needs no gate session. Never stops a run: a file it
// cannot read counts as none, one it cannot write is simply not kept.
const gatePassFile = (run) => join(run.logs, 'gate-pass.json');
/** @param {Run} run @returns {{ key: string, at: string, gate: any } | null} */
function savedGate(run) {
  let saved;
  try { saved = JSON.parse(readFileSync(gatePassFile(run), 'utf8')); } catch { return null; }
  if (!saved?.gate || typeof saved.at !== 'string' || saved.key !== gateKey(run.item, run.cfg)) return null;
  run.log(`#${run.issueNumber} gate · reused the passing gate from ${when(Date.parse(saved.at)).slice(11)}`);
  return saved;
}
/** @param {Run} run */
function saveGate(run, gate) {
  try {
    mkdirSync(run.logs, { recursive: true });
    writeFileSync(gatePassFile(run), JSON.stringify({ key: gateKey(run.item, run.cfg), at: new Date().toISOString(), gate }));
  } catch {}
}
/** @param {Run} run */
function forgetGate(run) {
  try { rmSync(gatePassFile(run), { force: true }); } catch {}
}

// The existing tests the sessions changed or deleted, as they reported them. An answer without the field has none.
const testChanges = (...answers) => answers.flatMap((a) => a?.test_changes ?? [])
  .map((c) => ({ file: agentText(c.file), test: agentText(c.test), reason: agentText(c.reason) }));
/** @typedef {ReturnType<typeof openRun>} Run */
/** @type {Record<string, (run: Run) => Promise<{ outcome: string, detail?: string }>>} */
const STAGES = {
  async explore(run) {
    const { cfg } = run;
    const out = await run.session('explore', {}, schemas.explore, { readOnly: true });
    await run.say(say.explore(out.writeup, out.easy_to_undo, out.small_reach));
    if (!(out.easy_to_undo && out.small_reach))
      run.park(say.reasons.needsDecision(cfg.triggers.explore, cfg.triggers.implement));
    stopIfParked(run, 'explore found it safe; not queued for implement');
    await run.unlabel(cfg.triggers.explore);
    await run.label(cfg.triggers.implement);
    return { outcome: 'promoted', detail: 'explore found it safe; queued for implement' };
  },

  async implement(run) {
    const { gh, cfg, branch, issueNumber, item } = run;
    // The gate judges the issue's claims at this pinned commit, since the branch may hold an earlier run's work;
    // the review diffs against the same commit, not the clone's origin ref.
    const base = await run.tree.againstBase();
    const passed = savedGate(run);
    const g = passed?.gate ?? await run.session('gate', { baseSha: base.sha }, schemas.gate, { readOnly: true, model: cfg.gateModel }); // unset: cfg.model
    const decision = gateDecision(g, cfg, { lastStop: run.lastStop });
    if (!decision.go) {
      forgetGate(run);
      run.park(decision.reason);
    }
    if (!passed) saveGate(run, g);
    const { model } = decision; // only the first draft; review and fix stay on cfg.model
    const w = await run.session('implement', {}, schemas.work, { model });
    if (w.status !== 'complete') run.park(say.reasons.couldNotFinish(w.detail || w.summary));
    if (!(await base.changes()).length) run.park(say.reasons.noChanges());

    const r = await run.session('review', { baseSha: base.sha }, schemas.review, { readOnly: true });
    let f = null, r2 = null;
    if (r.verdict === 'findings' && r.findings.length) {
      f = await run.session('fix', { findings: r.findings.map((x) => `- ${x}`).join('\n') }, schemas.work);
      if (f.status !== 'complete') run.park(say.reasons.couldNotFix(f.detail || f.summary));
      // The fix is always reviewed again. Findings again are a note in the body for you: no second fix, no draft, never a park.
      r2 = await run.session('review', { baseSha: base.sha }, schemas.review, { readOnly: true });
    }

    const { flags, notes, passWithout, fixed } = await run.verifyAndPush({ base });
    // Test concerns are for you, not the fix session; each one makes the pull request a draft.
    const { reviewed, findingsAfterFix, concerns } = reviewOutcome({ first: r, afterFix: r2, afterCheckFix: fixed?.review });
    const violations = [...flags, ...concerns.map((c) => `test concern from the review: ${c}`)];
    const body = prBody.render({
      issueNumber, warnings: violations, testsThatChange: testsThatChange(item.body), summary: agentText(w.summary), notes, testChanges: testChanges(w, f, fixed?.fix), reviewFindingsAfterFix: findingsAfterFix, testsPassWithout: passWithout,
      checks: cfg.checks, checksNote: fixed ? say.checksAfterFix(fixed.failed) : '', footer: footerFacts(run, issueNumber, g.confidence, run.logs, { model, difficulty: g.difficulty }),
    });
    run.step('pull request');
    let pr = await gh.findPullRequest(cfg, branch);
    if (!pr) pr = await gh.openPullRequest(cfg, { branch, title: item.title, body, draft: violations.length > 0 });
    else { // always: the issue may have changed since the body was written
      await gh.updatePullRequestBody(cfg, pr.number, body);
      if (violations.length && !pr.isDraft) await gh.setDraft(cfg, pr.number, true);
    }
    await run.say(say.pullRequest(pr.url));
    // A draft is the commonest reason a pull request is not merged: History says so from this step.
    if (violations.length && cfg.autoMerge) await timed(run.logs, 'auto-merge', async () => 'not auto-merged: draft', () => true, (m) => ({ result: m }));
    if (violations.length) parkDraft(say.reasons.draft(pr.url, list(violations)), pr.url, violations);
    stopIfParked(run, pr.url);
    if (cfg.autoMerge) run.step('auto-merge');
    // Timed in steps.jsonl with what became of it, so the cockpit's History can say; a refusal is not a failure.
    const merged = await timed(run.logs, 'auto-merge', async () => (cfg.autoMerge ? autoMerge(run, pr, g.difficulty, reviewed, passWithout) : null),
      (m) => m !== MERGE_CALL_FAILED, (m) => ({ result: m ?? AUTO_MERGE_RESULTS.off }));
    await run.label(cfg.states.done);
    await itemLabels(run).dropTrigger(run.target, cfg.triggers.implement);
    return { outcome: 'done', detail: merged ? `${pr.url} (${merged})` : pr.url };
  },

  async review(run) {
    const { cfg, item } = run;
    // What the rework changed is judged from the last push (the pull request's head on GitHub), not the local HEAD:
    // a rework stopped at the usage limit may have left commits that were never pushed, and the retry must judge and push them.
    const before = item.headSha ? { sha: item.headSha } : run.start ?? await run.tree.head(), since = thread(item.comments, cfg.owner).lastPush();
    // Only your comments are requests; a stop reason alone is not one.
    if (!promptInput(item, cfg, since).comments.length) run.park(say.NO_NEW_COMMENTS);
    const w = await run.session('rework', { since }, schemas.work);
    if (w.status !== 'complete') run.park(say.reasons.couldNotRework(w.detail || w.summary));
    // The answer is posted only once its commits are pushed: it marks the last push (thread().lastPush),
    // so posted before a push that then stopped, every retry would find no new comments.
    if ((await run.tree.head()).sha === before.sha) { // answered without changing anything
      await run.say(say.rework(w.summary));
      return finish(run, { draft: say.reasons.reworkDraft, detail: w.summary, trigger: cfg.triggers.review });
    }
    // Only what the rework changed: earlier flags are already on the pull request.
    const { flags, fixed } = await run.verifyAndPush({ since: before.sha, noAutoMerge: true });
    await run.say(say.rework(w.summary));
    return finish(run, { flags, fixed, changes: testChanges(w, fixed?.fix), draft: say.reasons.reworkDraft, detail: w.summary, trigger: cfg.triggers.review });
  },

  async merge(run) {
    const { cfg } = run;
    if ((await run.tree.mergeBase()) === 'conflict') await resolveConflict(run);
    const { flags, fixed } = await run.verifyAndPush({ noAutoMerge: true });
    await run.say(say.merged); // marks the last push: older stops no longer count
    return finish(run, { flags, fixed, changes: testChanges(fixed?.fix), draft: say.reasons.mergeDraft, detail: 'merged the base branch', trigger: cfg.triggers.merge });
  },
};
