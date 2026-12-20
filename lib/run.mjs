import { appendFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promptInput } from './eligibility.mjs';
import * as say from './comments.mjs';
import { thread, isFactory } from './thread.mjs';
import { issueOf } from './names.mjs';
import { renderPrompt } from './prompts.mjs';
import { usageOf, usageLine, refusalsOf } from './usage.mjs';
import { logPath, readLog } from './sessions.mjs';
import * as prBody from './pr-body.mjs';
import { usageLimitOf } from './limit.mjs';
import { saveImages, withImages } from './images.mjs';
import { verifyBranch } from './verify.mjs';
import { schemas } from './prompts.mjs';
import { fence, agentText } from './text.mjs';
import { runBoard } from './runs.mjs';
import { step as stepLine, longStep, sessionStarted, sessionEnded, checksFailed } from './log-lines.mjs';
/** @import { Item } from './github.mjs' */
/** @import { Config } from './settings.mjs' */
/** @import { Deps } from './stages.mjs' */
/** @import { Board, RunHandle } from './runs.mjs' */

// A step that runs this long gets a line in the log, then one again every LONG_STEP_AGAIN_MS while it runs.
// cfg.longStepMs ([first, again]) overrides both, for tests.
const LONG_STEP_MS = 2 * 60_000, LONG_STEP_AGAIN_MS = 5 * 60_000;
// 45s, 2m, 7m: how long a step has run, for its long-step line.
const ran = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m`);

// Logs each step of a session, and a long-step line while one step runs long. stop() ends the timer.
function stepLog(log, issue, name, cfg) {
  const [first, again] = cfg.longStepMs ?? [LONG_STEP_MS, LONG_STEP_AGAIN_MS];
  let timer;
  const later = (step, waited, wait) => {
    timer = setTimeout(() => {
      log(longStep(issue, name, ran(waited + wait), step));
      later(step, waited + wait, again);
    }, wait);
  };
  return {
    step: (step) => { clearTimeout(timer); log(stepLine(issue, name, step)); later(step, 0, first); },
    stop: () => clearTimeout(timer),
  };
}

// The protected files an issue lets its run change. A pull request gives none: on every later run a branch
// that changes protected files parks before setup, so only the first implement run needs the list.
/** @type {(item: Pick<Item, 'kind' | 'body'> & Partial<Item>) => string[]} */
export const protectedThatChangeOf = (item) => (item.kind === 'issue' ? prBody.listedPaths(item.body, 'Protected files that change') : []);

// What the factory does between sessions, for the footer's row (lib/screen.mjs). Never printed.
export const factoryStep = (log, issueNumber, text) => log(stepLine(issueNumber, 'factory', text));

// Status codes count only after "HTTP" or "error:", never bare: the branch name factory/issue-503 must not read as one.
const TRANSIENT_PUSH = /fatal error in|internal server error|(?:http|error:?)\s*50[0234]\b|the remote end hung up unexpectedly|early eof|could not resolve host|connection timed out|connection reset|failed to connect/i;
const PERMANENT_PUSH = /non-fast-forward|fetch first|protected branch|gh013|repository rule violations|authentication failed|permission denied|(?:http|error:?)\s*403\b/i;
/**
 * Whether a failed push is an error on GitHub's or the network's side that may pass if tried again (#409: "fatal error in commit_refs_rules").
 * @param {string} message the failed push's error message
 * @returns {boolean} true when it may pass; false for anything else, above all a moved branch, a real rule or bad credentials, which trying again cannot help
 */
export const transientPush = (message) => {
  const m = String(message ?? '');
  return !PERMANENT_PUSH.test(m) && TRANSIENT_PUSH.test(m);
};

// How long to wait before each try of a push after the first: 3 tries in all.
const PUSH_WAITS_MS = [10_000, 30_000];

// A test file's name: a.test.js, a.spec.ts, a_test.py, test_a.py.
const TEST_NAME = /^test_|[._-](test|spec)s?\./i;

// The test files an issue lists under "## Tests that change".
export const testsThatChange = (body) => prBody.listedPaths(body, 'Tests that change');

// The test files that may change for this item: from the issue's body, or from the factory's part of the pull request's.
/** @type {(item: Item) => string[]} */
const testsThatChangeOf = (item) => (item.kind === 'pr' ? prBody.parse(item.body).testsThatChange : testsThatChange(item.body));

// Agent text in a list, made safe for GitHub.
export const safe = (items) => (items ?? []).map(agentText);

// Command output folded away on GitHub, still in full for the agents that read the park comment.
export const folded = (text) => {
  const n = String(text).replace(/\n+$/, '').split('\n').length;
  return `<details><summary>Output (${n} ${n === 1 ? 'line' : 'lines'})</summary>\n\n${fence(text)}\n\n</details>`;
};
// Appends one of the factory's own steps (setup, a check run, testFiles, the wait for a check slot) to steps.jsonl
// in the issue's log folder, so runs can be compared. Not a session log: its name does not end in .json.
// A write that fails is ignored. extra adds fields, such as the run's stage on its setup step.
function stepTime(logs, step, start, ok, extra = {}) {
  try {
    mkdirSync(logs, { recursive: true });
    appendFileSync(join(logs, 'steps.jsonl'), `${JSON.stringify({ step, start: new Date(start).toISOString(), ms: Date.now() - start, ok, ...extra })}\n`);
  } catch { /* the times are only for comparing runs */ }
}
/**
 * Runs fn and times it as `step` in steps.jsonl (a write that fails is ignored). A throw counts as not ok.
 * @template T
 * @param {string} logs the issue's log folder
 * @param {string} step
 * @param {() => Promise<T>} fn
 * @param {(r: T) => unknown} [okOf] whether its result passed
 * @param {Record<string, unknown> | ((r: T) => Record<string, unknown>)} [extra] more fields for the step's line, such as
 *   `{ stage }` on the setup step, or made from fn's result (not called when fn throws)
 * @returns {Promise<T>} what fn gives; throws what fn throws
 */
export async function timed(logs, step, fn, okOf = (r) => /** @type {any} */ (r).ok, extra = {}) {
  const start = Date.now();
  let ok = false, more = typeof extra === 'function' ? {} : extra;
  try {
    const r = await fn();
    ok = Boolean(okOf(r));
    if (typeof extra === 'function') more = extra(r);
    return r;
  } finally { stepTime(logs, step, start, ok, more); }
}

// Judges (gate, review, explore) look at the change fresh, without earlier attempts.
const CODE_SESSIONS = ['implement', 'fix', 'rework', 'merge'];

/** A stop that needs the owner: the run parks with this message as its reason. */
export class Park extends Error {}
export const park = (reason) => { throw new Park(reason); };
/** A session failed at the Claude plan's usage limit: no park, the loop waits for the reset and runs the item again. */
export class UsageLimit extends Error {
  constructor(limit) { super('usage limit'); this.limit = limit; }
}

// Throws once a fatal error halted the run's target: the run starts nothing more and parks with that error.
const goOn = (/** @type {Board} */ board) => {
  const halted = board.halted();
  if (halted) throw new Error(halted);
};

/**
 * Opens one run of `stage` for `item`: the facts its stages share, and `session`, which runs one agent session.
 * Writes nothing and registers nothing until a session starts. The caller sets `dir` (the worktree) before the first session,
 * and `handle`, the run's place on `board` (deps.board, or a board of its own without one).
 * @param {Item} item
 * @param {string} stage
 * @param {Deps} deps
 * @param {number} port
 * @returns {{ item: Item, deps: Deps, port: number, p: any, gitDir: string, issueNumber: number, target: number, lastStop: string,
 *   gh: Deps['gh'], cfg: Config, log: (msg: string) => void, branch: string, logs: string, factoryCommit?: string, dir?: string, start?: { sha: string }, board: Board, handle?: RunHandle, parked: () => boolean,
 *   session: (name: string, vars: any, schema: object, opts?: { readOnly?: boolean, model?: string }) => Promise<any>,
 *   verifyAndPush: (opts?: VerifyOpts) => Promise<{ flags: string[], notes: string[], passWithout: string[], fixed: any }>,
 *   say: (body: string) => Promise<void>, label: (l: string) => Promise<void>, unlabel: (l: string) => Promise<void>,
 *   setDraft: () => Promise<void>, updateBody: (body: string) => Promise<void>,
 *   tree: { head: () => Promise<any>, againstBase: (opts?: { local?: boolean }) => Promise<any>, mergeBase: () => Promise<any>,
 *     mergeResolved: () => Promise<boolean>, isClean: () => Promise<boolean>, abortMerge: () => Promise<void>, keepLeftovers: () => Promise<any> },
 *   step: (text: string) => void, park: (reason: string) => never }}
 *   gitDir: the clone's git folder, which setup and the checks mount into their sandbox.
 *   gh, cfg, log, branch (the issue's branch), logs (its log folder), factoryCommit: what the stages read instead of
 *   deps and p. gh is for calls on other numbers (the pull request, the linked issue); say, label and the rest call it on `target`.
 *   deps, port, p, gitDir and dir are for lib/run.mjs and runItem only; no stage reads them.
 *   say, label, unlabel, setDraft, updateBody: call gh on `target`. setDraft turns the pull request back into a draft.
 *   tree: the workspace calls on the run's worktree (`dir`, read when called).
 *   step: logs a factory step for the footer. park: throws Park with the reason.
 *   session: returns the agent's answer. Throws Park when it was stopped, failed, or was read-only and changed the tree,
 *   UsageLimit at the plan's usage limit, and an Error when the run's target has halted (board.halted()).
 *   verifyAndPush: checks the branch and pushes it; see verifyAndPush below. Parks when it may not push, and throws as session does when the target has halted.
 */
export function openRun(item, stage, deps, port) {
  const { ws, cfg, log = () => {} } = deps;
  const target = item.number; // labels and comments go on the item that was labelled
  const issueNumber = issueOf(item);
  const p = ws.paths(issueNumber);
  const gitDir = join(p.clone, '.git');
  let seq = 0;
  // The issue's attached images, saved once per run before its first session: only from the trusted text
  // the prompt gets (the body and the owner's comments). Never stops the run: saveImages never throws.
  let images = null;
  const imagesOf = () => (images ??= item.kind !== 'issue' || !deps.downloadImage ? Promise.resolve(new Map())
    : (async () => {
      const trusted = promptInput(item, cfg);
      const saved = await saveImages([trusted.body, ...trusted.comments], join(p.logs, 'images'), deps.downloadImage);
      const files = [...saved.values()].filter((r) => r.file).length;
      if (saved.size) log(`#${issueNumber} saved ${files} of ${saved.size} attached images for the agents`);
      return saved;
    })());
  // Where the run is recorded, so that after a fatal error the factory can park it itself (board.halt).
  const board = deps.board ?? runBoard({ cfg, gh: deps.gh, log });

  /** @type {ReturnType<typeof openRun>} */
  const run = {
    item, deps, port, p, gitDir, issueNumber, target, lastStop: '', board,
    gh: deps.gh, cfg, log, branch: p.branch, logs: p.logs, factoryCommit: deps.factoryCommit,
    /** Whether the run is parked: by the factory after a fatal error (board.halt), or by itself. */
    parked: () => run.handle?.parked() ?? false,
    session: async (name, vars, schema, { readOnly = false, model } = {}) => {
      goOn(board);
      const before = readOnly ? await ws.headInfo(run.dir) : null;
      // A reply like `1a` reaches every session, the gate too, as the question and the chosen option,
      // read against the newest not-clear stop before that reply.
      const all = item.comments ?? [];
      const said = thread(all, cfg);
      const expanded = all.map((c) => (isFactory(c.body) ? c : { ...c, body: say.expandAnswers(c.body, said.lastNotClear(c.at)) }));
      const input = promptInput({ ...item, comments: expanded }, cfg, vars.since ?? null);
      const saved = await imagesOf(); // the agent Reads the saved file named in place of its link
      const body = withImages(input.body, saved), comments = input.comments.map((c) => withImages(c, saved));
      // With a saved image, the session may Read the issue's images folder (agentSettings), nothing else of its logs.
      const imagesDir = [...saved.values()].some((r) => r.file) ? join(p.logs, 'images') : null;
      const prompt = renderPrompt(name, {
        number: issueNumber, branch: p.branch, base: cfg.baseBranch, title: input.title, body: body || '(empty)',
        comments: comments.length ? comments.map((c) => `- ${c}`).join('\n') : '(none)',
        lastStop: CODE_SESSIONS.includes(name) ? run.lastStop : '', writeup: said.lastWriteup(), protectedThatChange: protectedThatChangeOf(item), ...vars,
      }, cfg);
      log(sessionStarted(issueNumber, name));
      const logFile = logPath(p.logs, ++seq, name);
      const steps = stepLog(log, issueNumber, name, cfg), stop = new AbortController();
      // Called with a reason, the factory stops the session (a fatal error) and the park says that reason.
      let why = null;
      const stopper = (reason) => { why = reason ?? null; stop.abort(); };
      const offStop = run.handle?.onStop(stopper); // board.stop (the footer's `k`) and board.halt call it
      let r;
      try {
        r = await deps.runAgent({ cwd: run.dir, prompt, schema, readOnly, session: name, cfg: { ...cfg, ...(model && { model }), ...(imagesDir && { imagesDir }) }, port, logFile, onStep: steps.step, signal: stop.signal });
      } finally {
        steps.stop();
        offStop?.();
      }
      const text = readLog(logFile); // what the session used; never a reason to park
      const usage = text === null ? null : usageOf(text);
      // A session without a result (timed out, killed) has no usage, but its log still tells the refused tool calls.
      const used = text === null ? null : usage ? usageLine(usage, { local: cfg.localRun }) : usageLine({ denials: refusalsOf(text).length });
      if (used !== null) log(sessionEnded(issueNumber, name, used));
      if (r.stopped) park(why ? say.reasons.factoryError(why) : say.reasons.stoppedByYou(name));
      const changed = async () => readOnly && (!(await ws.isClean(run.dir)) || (await ws.headInfo(run.dir)).sha !== before.sha);
      // Only claude's own stream says a limit was hit, never the agent's text; a local model has no plan limit.
      const limit = !r.ok && !cfg.localRun ? usageLimitOf(text) : null;
      if (limit) {
        if (await changed()) park(say.reasons.readOnlyChanged(name)); // a read-only session leaves a clean tree for the retry
        throw new UsageLimit(limit);
      }
      if (!r.ok) park(say.reasons.stepFailed(name, r.reason));
      if (await changed()) park(say.reasons.readOnlyChanged(name));
      return r.output;
    },
    verifyAndPush: (opts) => verifyAndPush(run, opts),
    say: (body) => run.deps.gh.comment(cfg, target, body),
    label: (l) => run.deps.gh.addLabel(cfg, target, l),
    unlabel: (l) => run.deps.gh.removeLabel(cfg, target, l),
    setDraft: () => run.deps.gh.setDraft(cfg, target, true),
    updateBody: (body) => run.deps.gh.updatePullRequestBody(cfg, target, body),
    tree: {
      head: () => ws.headInfo(run.dir),
      againstBase: (opts) => ws.againstBase(run.dir, opts),
      mergeBase: () => ws.mergeBase(run.dir),
      mergeResolved: () => ws.mergeResolved(run.dir),
      isClean: () => ws.isClean(run.dir),
      abortMerge: () => ws.abortMerge(run.dir),
      keepLeftovers: () => ws.keepLeftovers(run.dir),
    },
    step: (text) => factoryStep(log, issueNumber, text),
    park,
  };
  return run;
}

// Steps shared by every stage that produces commits: nothing left uncommitted,
// the branch passes lib/verify.mjs, the factory's own check run is green, then push.
// A failed check gets one fix session and a read-only review, then all of this again on the new commit;
// a second failure stops. Held-out checks and checks that timed out stop at once.
// Returns { flags, notes, passWithout, fixed }: why the pull request should be a draft, and what it should mention;
// with `since`, only for what changed after it. fixed: what the fix after a failed check did, or null.
// With `base` (a pinned view) and cfg.testFiles set, it also gives passWithout: the branch's new and changed tests that pass on the base's code.
// Once the run's target has halted it throws the halt's error: before each round, each turn in a check slot and each push.
// With `noAutoMerge`, a pull request on auto-merge gets it turned off before the push, so GitHub never merges it unread.
/**
 * @typedef {{ since?: string | null, base?: { sha: string } | null, noAutoMerge?: boolean }} VerifyOpts
 * @param {ReturnType<typeof openRun>} run
 * @param {VerifyOpts} [opts]
 */
async function verifyAndPush(run, { since = null, base = null, noAutoMerge = false } = {}) {
  const { deps: { gh, ws, cfg, runChecks, runTestFiles, log = () => {}, checkSlots = (fn) => fn(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }, dir, p, port, gitDir, issueNumber, item } = run;
  const step = (text) => factoryStep(log, issueNumber, text);
  // Times the wait for a free check slot, when there is one, and then the step itself (`name` in steps.jsonl),
  // with `extra`: what ran, made from the step's result.
  const inTurn = (text, name, fn, okOf, extra) => {
    const asked = Date.now();
    let waited = false;
    return checkSlots(() => {
      goOn(run.board); // it may have halted during the wait: leave the slot to the other targets
      if (waited) stepTime(p.logs, 'check slot', asked, true);
      step(text);
      return timed(p.logs, name, fn, okOf, extra);
    }, () => {
      waited = true;
      log(`#${issueNumber} waits for a free check slot (${cfg.maxParallelChecks} at a time)`);
      step('waiting for a check slot');
    });
  };
  let head, verdict, checks, fixed = null;
  for (;;) {
    goOn(run.board);
    step('brakes');
    const ready = await ws.preparePush(dir, p.branch);
    if (ready.refused === 'not-on-branch') park(say.reasons.notOnBranch(p.branch, ready.branch));
    if (ready.refused === 'uncommitted') park(say.reasons.uncommitted());
    head = ready.sha; // what the brakes and checks look at is what gets pushed
    if (ready.reattached) log(`#${issueNumber} HEAD was detached; moved ${p.branch} to ${head.slice(0, 7)}`);
    /** @type {{ park: string | null, flags: string[], notes?: string[] }} */
    verdict = await verifyBranch(ws, cfg, dir, { since, testsThatChange: testsThatChangeOf(item) });
    // Findings quote paths and added lines the agent chose: made safe before they reach GitHub.
    if (verdict.park) park(agentText(verdict.park));
    // The page shows the checks that ran; held-out checks only as a count, kept from it as from the agents.
    const ran = { commands: (cfg.checks ?? []).map(([cmd, args]) => [cmd, ...args].join(' ')), heldOut: cfg.heldOutChecks?.length ?? 0 };
    checks = await inTurn(cfg.heldOutChecks?.length ? 'checks and held-out checks' : 'checks', 'checks', () => runChecks(dir, cfg, port, gitDir, { inCopy: ws.inCopy }), // held-out checks run in a throwaway copy
      undefined, (r) => ({ ...ran, failed: r.failed ?? null }));
    if (!checks.ok && checks.heldOut) { // agents read park comments: keep what the held-out tests check from them
      log(`#${issueNumber} held-out check output:\n${checks.output}`);
      park(say.reasons.heldOutFailed(checks.failed));
    }
    // Refused held-out checks are a factory config error: no fix session can repair it, nor may it see it.
    if (checks.ok || checks.timedOut || checks.failed === 'held-out checks' || fixed) break;
    log(checksFailed(issueNumber));
    fixed = await fixFailedCheck(run, checks, base);
  }
  if (!checks.ok) park(say.reasons.checkFailed(checks.failed, folded(checks.output)));
  let passWithout = [];
  if (base && cfg.testFiles) {
    // Fakes and contract helpers in testSupport are not tests of their own, nor are helper modules
    // (steps.mjs, helpers.mjs): a file with no tests passes, so only files named as tests run.
    const isSupport = (f) => (cfg.testSupport ?? []).some((d) => f.startsWith(d));
    const isTest = (f) => !isSupport(f) && TEST_NAME.test(basename(f));
    // One file per call: a timeout names that file alone and the others still run. A file that hangs on the base
    // counts as not passing there; only a branch that cannot be put back stops the run (testsOnBase throws).
    const eachFile = async (files) => {
      const passed = [], timedOut = [];
      for (const file of files.filter(isTest)) {
        const r = await runTestFiles(dir, cfg, port, gitDir, [file]);
        if (r.timedOut) timedOut.push(file);
        else if (r.passed.includes(file)) passed.push(file);
      }
      return { files: files.filter(isTest).length, passed, timedOut };
    };
    const onBase = await ws.testsOnBase(dir, base.sha, cfg.testDirs ?? [], (files) =>
      inTurn('tests on the base', 'testFiles', () => eachFile(files), (r) => !r?.timedOut.length,
        (r) => ({ files: r.files, passed: r.passed.length, timedOut: r.timedOut.length })));
    for (const file of onBase?.timedOut ?? []) log(`#${issueNumber} ${file} timed out on the base; counted as not passing`);
    passWithout = onBase?.passed ?? [];
  }
  goOn(run.board); // before auto-merge is turned off, too
  step('push');
  if (noAutoMerge && item.kind === 'pr' && item.autoMerge) await gh.disableAutoMerge(cfg, item.number); // throws: no push
  // Safe to try again: push sends exactly `head` and never forces, so a try that did land makes the next a no-op.
  for (let i = 0; ; i++) {
    goOn(run.board); // the waits between tries are long enough for a halt
    try {
      await ws.push(dir, p.branch, head);
      break;
    } catch (e) {
      if (!(e instanceof Error) || !transientPush(e.message)) throw e;
      if (i === PUSH_WAITS_MS.length) {
        e.message += ` (tried ${i + 1} times)`;
        throw e;
      }
      log(`#${issueNumber} push failed on GitHub's side; trying again in ${PUSH_WAITS_MS[i] / 1000} s`);
      await sleep(PUSH_WAITS_MS[i]);
    }
  }
  return { flags: safe(verdict.flags), notes: safe(verdict.notes), passWithout, fixed };
}

// The finding a fix session gets for a failed check: the command and the end of its output.
const checkFinding = (checks) => `- The factory's check \`${checks.failed}\` failed on this branch. The end of its output:\n\n${fence(checks.output)}`;

// One fix session for a failed check, then a read-only review of the branch, unless the fix committed nothing
// (a flaky test, say): then the checks just run once more. Parks when the fix cannot finish.
// Returns { failed, fix, review }: the check that failed, the fix's answer, the review's answer or null.
async function fixFailedCheck(run, checks, base) {
  const { deps: { ws }, dir } = run;
  const before = (await ws.headInfo(dir)).sha;
  const fix = await run.session('fix', { findings: checkFinding(checks) }, schemas.work);
  if (fix.status !== 'complete') park(say.reasons.couldNotFixCheck(checks.failed, fix.detail || fix.summary));
  if ((await ws.headInfo(dir)).sha === before) return { failed: checks.failed, fix, review: null };
  const baseSha = (base ?? (await ws.againstBase(dir))).sha;
  const review = await run.session('review', { baseSha }, schemas.review, { readOnly: true });
  return { failed: checks.failed, fix, review };
}
