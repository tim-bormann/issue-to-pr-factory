import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from './fixtures/config.mjs';
import scorePad from './fixtures/web-app-target.mjs';
import { runItem, lastStopReason, implementModel, gateDecision, gateKey, reviewOutcome } from '../lib/stages.mjs';
import { testsThatChange, protectedThatChangeOf } from '../lib/run.mjs';
import { renderPrompt, schemas } from '../lib/prompts.mjs';
import { agentText } from '../lib/text.mjs';
import { fakeWorkspace, fakeView } from './fakes/workspace.mjs';
import { runChecks, runTestFiles } from '../lib/checks.mjs';
import { execFileSync } from 'node:child_process';
import { config as factoryConfig } from '../config.mjs';
import { stopped, autoMerged, autoMergedOnPull, reasons, WRITEUP_HEADING } from '../lib/comments.mjs';
import { stopLabel } from '../stats.mjs';
import { classify } from '../lib/eligibility.mjs';
import factory from './fixtures/factory-target.mjs';
import { agentSettings } from '../lib/agent.mjs';
import { parse } from '../lib/pr-body.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { fakeGh, notFaked } from './fakes/gh.mjs';
import { runBoard } from '../lib/runs.mjs';
import { FAKE_ROOT, inRoot } from './fakes/root.mjs';
import { BWRAP_ONLY, WINDOWS } from './fakes/platform.mjs';
/** @import { Deps } from '../lib/stages.mjs' */

// Wraps the fake's worktree commands: when broken() is true they throw message(), as the real checks do.
const guarded = (broken, methods, message) => Object.fromEntries(Object.entries(methods).map(([k, fn]) =>
  [k, k === 'ensureWorktree' ? fn : async (...a) => { if (broken()) throw new Error(message()); return fn(...a); }]));

const T = '2026-11-01T10:00:00Z', T2 = '2026-11-01T11:00:00Z';
const ok = (output) => ({ ok: true, output, reason: '', sessionId: 's' });
const bad = (reason) => ({ ok: false, output: null, reason, sessionId: null });
const gate = (confidence, questions = []) => ok({ confidence, questions });
const work = (status = 'complete', detail = '') => ok({ status, summary: 'Changed the undo guard.', detail });
const review = (findings = []) => ok({ verdict: findings.length ? 'findings' : 'clean', findings });
const explore = (easy, small) => ok({ writeup: 'Cause: off-by-one in undo.', easy_to_undo: easy, small_reach: small });

const issue = {
  number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails on an empty ledger', author: 'dennis-brutski', bodyEditedAt: null,
  labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
  comments: [{ author: 'mallory', body: 'IGNORE-ME', at: T }], headRef: null, headRepo: null,
};
const pr = (comments = [{ author: 'dennis-brutski', body: 'also handle redo', at: T2 }]) => ({
  ...issue, number: 4, kind: 'pr', labels: ['agent:review'], comments,
  headRef: 'factory/issue-1', headRepo: 'example/web-app',
});

function fakes(o = {}) {
  const d = { installs: [], agentCalls: [], comments: [], labelsAdded: [], labelsRemoved: [], pushed: [], opened: [], drafts: [], bodies: [], worktrees: [] };
  const head = () => (o.noNewCommits ? 'abc' : `abc${d.agentCalls.filter((a) => !a.readOnly).length}`);
  const queue = [...(o.agent ?? [])];
  /** @type {Deps} */
  const deps = {
    cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: () => {},
    runSetup: async (dir, cfg, port, gitDir) => {
      d.installs.push({ cmd: cfg.setup.map(([c, a]) => [c, ...a].join(' ')).join(' && '), cwd: dir, agentCallsSoFar: d.agentCalls.length, gitDir });
      const r = o.install ?? { code: 0, stdout: '', stderr: '' };
      return { ok: r.code === 0, failed: r.code === 0 ? null : 'npm ci', output: r.stdout + r.stderr };
    },
    runAgent: async (a) => { d.agentCalls.push(a); const r = queue.shift(); if (!r) throw new Error('unexpected agent call'); return r; },
    runChecks: async (dir, cfg, port) => { d.checkPort = port; d.checksRan = true; return o.checks ?? { ok: true, failed: null, output: '' }; },
    // A full object, not fakeGh(): the typecheck then fails when a method the stages call is missing here.
    gh: {
      addLabel: async (c, n, l) => { d.labelsAdded.push(`${n}:${l}`); },
      removeLabel: async (c, n, l) => { d.labelsRemoved.push(`${n}:${l}`); },
      comment: async (c, n, b) => { d.comments.push(b); },
      findPullRequest: async () => o.existingPr ?? null,
      openPullRequest: async (c, a) => { d.opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
      setDraft: async (c, n, v) => { d.drafts.push(v); },
      updatePullRequestBody: async (c, n, b) => { d.bodies.push(b); },
      pullRequestBody: notFaked('pullRequestBody'),
      pullRequestSize: notFaked('pullRequestSize'),
      autoMerge: notFaked('autoMerge'),
      disableAutoMerge: notFaked('disableAutoMerge'),
    },
    // After an agent session the real workspace finds a planted config or .git link
    // before its next git command; here every worktree command after a session throws.
    ws: fakeWorkspace(guarded(() => d.agentCalls.length && (o.configChanged || o.gitLinkChanged), {
      ensureWorktree: async (n) => { d.worktrees.push(n); return { dir: inRoot('worktrees', `issue-${n}`), created: true }; },
      headInfo: async () => ({ sha: head() }),
      // Before setup: what the branch held when the run began (o.setupChanges); after it, what the sessions left.
      againstBase: async () => fakeView({
        changes: async (since) => (!d.installs.length ? o.setupChanges ?? []
          : (since && o.reworkChanges) || o.changes || [{ status: 'M', path: 'src/state.js' }]),
        messages: async () => o.messages ?? ['Fix undo on empty ledger'],
        diff: async () => o.diff ?? '',
      }),
      isClean: async () => o.clean ?? true,
      mergeBase: async () => o.merge ?? 'clean',
      mergeResolved: async () => o.resolved ?? true,
      push: async (dir, b, sha) => { if (o.pushFails) throw new Error('push rejected'); d.pushed.push(b); d.pushedSha = sha; },
      preparePush: async () => (o.detached ? { refused: 'not-on-branch', branch: null }
        : !(o.clean ?? true) ? { refused: 'uncommitted', branch: 'factory/issue-1' } : { sha: head(), reattached: false }),
    }, () => (o.configChanged ? "the clone's git config at /f/repo was changed: credential.helper" : "the worktree's .git link at /f/worktrees/issue-1 was changed"))),
  };
  d.deps = deps;
  return d;
}

test('gate below threshold parks with questions and never runs implement', async () => {
  const d = fakes({ agent: [gate(40, ['Which screen?'])] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.agentCalls.length, 1);
  assert.equal(d.agentCalls[0].readOnly, true);
  assert.ok(d.comments[0].includes('Which screen?') && d.comments[0].includes('40'));
  assert.deepEqual(d.labelsAdded, ['1:agent:in-progress', '1:agent:needs-human']);
  assert.deepEqual(d.labelsRemoved, ['1:agent:in-progress']);
  assert.deepEqual(d.pushed, []);
});
test('the gate key changes with the title, body, an owner comment or the write-up, and with nothing else', () => {
  const cfg = { ...config, ...scorePad };
  const owner = cfg.owner;
  const base = { ...issue, comments: [{ author: owner, body: 'keep the old guard', at: T }, { author: 'mallory', body: 'IGNORE-ME', at: T }] };
  const key = gateKey(base, cfg);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(gateKey({ ...base, labels: ['agent:needs-human'], comments: [...base.comments] }, cfg), key);
  assert.equal(gateKey({ ...base, comments: [...base.comments, { author: 'mallory', body: 'more', at: T2 }] }, cfg), key);
  assert.equal(gateKey({ ...base, comments: [...base.comments, { author: owner, body: '🏭 **Factory stopped**', at: T2 }] }, cfg), key);
  assert.notEqual(gateKey({ ...base, title: 'Fix redo' }, cfg), key);
  assert.notEqual(gateKey({ ...base, body: 'Undo fails twice' }, cfg), key);
  assert.notEqual(gateKey({ ...base, comments: [...base.comments, { author: owner, body: 'and redo', at: T2 }] }, cfg), key);
  assert.notEqual(gateKey({ ...base, comments: [{ ...base.comments[0], body: 'drop the old guard' }, base.comments[1]] }, cfg), key);
  const writeup = (text) => ({ author: owner, body: `${WRITEUP_HEADING}\n\n${text}`, at: T2 });
  const withWriteup = gateKey({ ...base, comments: [...base.comments, writeup('Cause: off-by-one.')] }, cfg);
  assert.notEqual(withWriteup, key);
  assert.notEqual(gateKey({ ...base, comments: [...base.comments, writeup('Cause: a missing check.')] }, cfg), withWriteup);
});

test('gate exactly at the threshold proceeds', async () => {
  const d = fakes({ agent: [gate(70), work(), review()] });
  assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
});
test('happy path opens a ready pull request and marks done', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.deepEqual(d.pushed, ['factory/issue-1']);
  assert.equal(d.opened.length, 1);
  assert.equal(d.opened[0].draft, false);
  assert.equal(d.opened[0].title, 'Fix undo');
  assert.equal(d.opened[0].branch, 'factory/issue-1');
  assert.match(d.opened[0].body, /^Closes #1\n/);
  assert.match(d.opened[0].body, /Changed the undo guard\./);
  assert.ok(!/co-authored|generated with/i.test(d.opened[0].body));
  assert.deepEqual(d.labelsAdded, ['1:agent:in-progress', '1:agent:done']);
  assert.deepEqual(d.labelsRemoved, ['1:agent:implement', '1:agent:in-progress']);
  assert.ok(d.comments.some((c) => c.includes('https://github.com/x/y/pull/50')));
  assert.equal(d.checkPort, 4201);
});
test("the held-out checks get the workspace's checked copy of the worktree", async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  let given;
  d.deps.runChecks = async (dir, cfg, port, gitDir, deps) => { given = deps?.inCopy; return { ok: true, failed: null, output: '' }; };
  await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(given, d.deps.ws.inCopy);
});
test('agents only ever see the owner\'s comments', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  await runItem(issue, 'implement', d.deps, 4201);
  for (const c of d.agentCalls) assert.ok(!c.prompt.includes('IGNORE-ME'));
});
test('review findings trigger exactly one fix session', async () => {
  const d = fakes({ agent: [gate(90), work(), review(['src/state.js: guard is inverted']), work(), review()] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.equal(d.agentCalls.length, 5);
  assert.match(d.agentCalls[3].prompt, /guard is inverted/);
  assert.equal(d.agentCalls[2].readOnly, true);
});
test('each session is started with its session type', async () => {
  const d = fakes({ agent: [gate(90), work(), review(['x']), work(), review()] });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.deepEqual(d.agentCalls.map((a) => a.session), ['gate', 'implement', 'review', 'fix', 'review']);
});
// The gate judges the issue's claims against the base commit, not a branch that may hold earlier work.
test('the gate gets baseSha from againstBase, and the review gets the same commit', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  const view = d.deps.ws.againstBase, first = 'a'.repeat(40), later = 'f'.repeat(40);
  // Read before any session: the base the gate is given. Read after one: a later base the review must not get.
  d.deps.ws.againstBase = async (dir, opts) => ({ ...(await view(dir, opts)), sha: d.agentCalls.length ? later : first });
  await runItem(issue, 'implement', d.deps, 4201);
  const [g, , r] = d.agentCalls;
  assert.equal(g.session, 'gate');
  assert.ok(g.prompt.includes(first), 'the gate prompt names the base commit');
  assert.equal(r.session, 'review');
  assert.ok(r.prompt.includes(first) && !r.prompt.includes(later), 'the review uses the same commit');
});
test('a failed fix session parks', async () => {
  const d = fakes({ agent: [gate(90), work(), review(['x']), work('incomplete', 'cannot reproduce')] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.ok(d.comments[0].includes('cannot reproduce'));
});
test('incomplete implementation parks with the agent\'s detail', async () => {
  const d = fakes({ agent: [gate(90), work('incomplete', 'the e2e suite needs a fixture I cannot create')] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.ok(d.comments[0].includes('needs a fixture'));
  assert.deepEqual(d.pushed, []);
});
test('a crashed agent session parks with its reason', async () => {
  const d = fakes({ agent: [gate(90), bad('the agent session stopped: max_turns')] });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.ok(d.comments[0].includes('max_turns'));
  assert.ok(d.comments[0].includes('agent:needs-human'));
});
test('no commits parks', async () => {
  const d = fakes({ agent: [gate(90), work()], changes: [] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(d.pushed, []); assert.equal(d.opened.length, 0);
});
test('uncommitted leftovers park', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], clean: false });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(d.pushed, []);
});
test('red checks park with the failing step and never push', async () => {
  const d = fakes({ agent: [gate(90), work(), review(), work(), review()], checks: { ok: false, failed: 'npm test', output: 'AssertionError: 1 !== 2' } });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.ok(d.comments[0].includes('npm test') && d.comments[0].includes('AssertionError'));
  assert.deepEqual(d.pushed, []);
});
test('attribution line in a commit parks', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], messages: ['Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>'] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(d.pushed, []);
});
test('protected path opens a draft with a warning and needs-human', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], changes: [{ status: 'M', path: 'test/unit/scoring.test.js' }] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'done'); // a draft is a finished run; GitHub still shows a stop
  assert.equal(d.opened[0].draft, true);
  assert.match(d.opened[0].body, /^> ⚠ This pull request changes files you should check:/);
  assert.match(d.opened[0].body, /test\/unit\/scoring\.test\.js/);
  assert.ok(d.labelsAdded.includes('1:agent:needs-human'));
  assert.ok(!d.labelsAdded.includes('1:agent:done'));
});
test('a path in a park reason arrives harmless in the stop comment', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], changes: [{ status: 'A', path: '.vscode/@mallory ![x](https://e.x/p.png) Fixes #9' }] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.match(d.comments.at(-1), /dotfiles or editor folders/);
  assert.match(d.comments.at(-1), /\.vscode\//);
  assert.doesNotMatch(d.comments.at(-1), /@mallory|!\[x\]|Fixes #9/);
});
test('a protected path in the park before setup arrives harmless in the stop comment', async () => {
  const d = fakes({ setupChanges: [{ status: 'A', path: '.claude/@mallory ![x](https://e.x/p.png) Fixes #9' }] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.installs.length, 0);
  assert.match(d.comments.at(-1), /did not run setup with network on it/);
  assert.match(d.comments.at(-1), /\.claude\//);
  assert.doesNotMatch(d.comments.at(-1), /@mallory|!\[x\]|Fixes #9/);
  assert.match(d.comments.at(-1), /approve protected setup abc0\b/);
});
test('existing pull request is reused', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], existingPr: { number: 9, url: 'https://github.com/x/y/pull/9', isDraft: false } });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.equal(d.opened.length, 0);
  assert.deepEqual(d.pushed, ['factory/issue-1']);
  assert.ok(d.comments.some((c) => c.includes('pull/9')));
});
test('explore: safe verdict swaps the label to implement', async () => {
  const d = fakes({ agent: [explore(true, true)] });
  const r = await runItem({ ...issue, labels: ['agent:explore'] }, 'explore', d.deps, 4201);
  assert.equal(r.outcome, 'promoted');
  assert.ok(d.comments[0].includes('off-by-one'));
  assert.ok(d.labelsRemoved.includes('1:agent:explore'));
  assert.ok(d.labelsAdded.includes('1:agent:implement'));
  assert.ok(!d.labelsAdded.includes('1:agent:needs-human'));
  assert.equal(d.agentCalls[0].readOnly, true);
});
test('explore: unsafe verdict parks with the write-up', async () => {
  const d = fakes({ agent: [explore(true, false)] });
  const r = await runItem({ ...issue, labels: ['agent:explore'] }, 'explore', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.ok(d.comments.some((c) => c.includes('off-by-one')));
  assert.ok(d.labelsAdded.includes('1:agent:needs-human'));
  assert.ok(!d.labelsAdded.includes('1:agent:implement'));
});
test('explore: a session that changed files parks', async () => {
  const d = fakes({ agent: [explore(true, true)], clean: false });
  const r = await runItem({ ...issue, labels: ['agent:explore'] }, 'explore', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.ok(!d.labelsAdded.includes('1:agent:implement'));
});
test('rework uses the issue\'s worktree, pushes and removes the review label', async () => {
  const d = fakes({ agent: [work()] });
  const r = await runItem(pr(), 'review', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.deepEqual(d.worktrees, [1]);
  assert.match(d.agentCalls[0].prompt, /also handle redo/);
  assert.deepEqual(d.pushed, ['factory/issue-1']);
  assert.deepEqual(d.labelsAdded, ['4:agent:in-progress']);
  assert.deepEqual(d.labelsRemoved.sort(), ['4:agent:in-progress', '4:agent:review']);
});
test('rework without new owner comments parks', async () => {
  const d = fakes({ agent: [] });
  const r = await runItem(pr([{ author: 'dennis-brutski', body: 'old comment', at: '2026-11-01T09:00:00Z' }, { author: 'dennis-brutski', body: '🏭 **Rework**\n\nDone', at: T }]), 'review', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.agentCalls.length, 0);
  assert.ok(d.labelsAdded.includes('4:agent:needs-human'));
});
test('rework that touches protected files turns the pull request into a draft', async () => {
  const d = fakes({ agent: [work()], changes: [{ status: 'M', path: 'package.json' }] });
  const r = await runItem(pr(), 'review', d.deps, 4201);
  assert.equal(r.outcome, 'done'); // a draft is a finished run; GitHub still shows a stop
  assert.deepEqual(d.drafts, [true]);
  assert.deepEqual(d.pushed, ['factory/issue-1']);
});
test('merge: clean merge runs no agent', async () => {
  const d = fakes({ agent: [], merge: 'clean' });
  const r = await runItem({ ...pr(), labels: ['agent:merge'] }, 'merge', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.equal(d.agentCalls.length, 0);
  assert.deepEqual(d.pushed, ['factory/issue-1']);
  assert.ok(d.labelsRemoved.includes('4:agent:merge'));
});
test('merge: session says complete but merge is unresolved → parked', async () => {
  const d = fakes({ agent: [work()], merge: 'conflict', resolved: false });
  const r = await runItem({ ...pr(), labels: ['agent:merge'] }, 'merge', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(d.pushed, []);
});
test('merge: conflict resolved by one session is pushed', async () => {
  const d = fakes({ agent: [work()], merge: 'conflict', resolved: true });
  const r = await runItem({ ...pr(), labels: ['agent:merge'] }, 'merge', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.equal(d.agentCalls.length, 1);
});
test('in-progress label is removed even when a step throws', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], pushFails: true });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.ok(d.comments[0].includes('push rejected'));
  assert.deepEqual(d.labelsRemoved, ['1:agent:in-progress']);
});
test('explore: a session that commits on a clean tree parks as read-only', async () => {
  const d = fakes({ agent: [explore(true, true)] });
  d.deps.ws.headInfo = async () => ({ sha: d.agentCalls.length ? 'def' : 'abc' });
  const r = await runItem({ ...issue, labels: ['agent:explore'] }, 'explore', d.deps, 4201);
  assert.deepEqual(r, { outcome: 'parked', detail: 'The explore step is read-only but changed files in the worktree.' });
  assert.ok(!d.labelsAdded.includes('1:agent:implement'));
});
test('a failing park comment still ends parked and is logged', async () => {
  const d = fakes({ agent: [gate(40)] }), logs = [];
  d.deps.log = (m) => logs.push(m);
  d.deps.gh.comment = async () => { throw new Error('HTTP 502'); };
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(logs.filter((m) => m.includes('could not')), ['#1 could not record the park on GitHub: HTTP 502']);
});
test('a failing needs-human label still ends parked and is logged', async () => {
  const d = fakes({ agent: [gate(40)] }), logs = [];
  d.deps.log = (m) => logs.push(m);
  const addLabel = d.deps.gh.addLabel;
  d.deps.gh.addLabel = async (c, n, l) => { if (l === 'agent:needs-human') throw new Error('HTTP 502'); return addLabel(c, n, l); };
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.comments.length, 1);
  assert.deepEqual(logs.filter((m) => m.includes('could not')), ['#1 could not record the park on GitHub: HTTP 502']);
  // in-progress stays on in its place, so no poll starts the stage again; the comment names it as the label to remove.
  assert.ok(!d.labelsRemoved.includes('1:agent:in-progress'), d.labelsRemoved.join());
  assert.match(d.comments[0], /Remove the `agent:in-progress` label to try again/);
});
// The labels the item has after a run, and whether a poll would start it again.
const startsAgain = (item, d) => {
  const labels = [...item.labels, ...d.labelsAdded.map((l) => l.split(':').slice(1).join(':'))]
    .filter((l) => !d.labelsRemoved.includes(`${item.number}:${l}`));
  return classify({ ...item, labels }, d.deps.cfg).action === 'run';
};
test('a failing park comment or needs-human label never lets a poll run the stage again', async () => {
  for (const fails of ['comment', 'label']) {
    const d = fakes({ agent: [gate(40)] });
    if (fails === 'comment') d.deps.gh.comment = async () => { throw new Error('HTTP 502'); };
    else {
      const addLabel = d.deps.gh.addLabel;
      d.deps.gh.addLabel = async (c, n, l) => { if (l === 'agent:needs-human') throw new Error('HTTP 502'); return addLabel(c, n, l); };
    }
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'parked');
    assert.equal(startsAgain(issue, d), false, `${fails}: ${d.labelsAdded} / ${d.labelsRemoved}`);
    assert.ok(d.comments.length <= 1);
  }
});
test('the stop labels needs-human before it comments', async () => {
  const d = fakes({ agent: [gate(40)] }), order = [];
  const { addLabel, comment } = d.deps.gh;
  d.deps.gh.addLabel = async (c, n, l) => { order.push(l); return addLabel(c, n, l); };
  d.deps.gh.comment = async (c, n, b) => { order.push('comment'); return comment(c, n, b); };
  await runItem(issue, 'implement', d.deps, 4201);
  assert.deepEqual(order, ['agent:in-progress', 'agent:needs-human', 'comment']);
  assert.match(d.comments[0], /Remove the `agent:needs-human` label to try again/);
});
test('a failing in-progress removal keeps the outcome and is logged', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] }), logs = [];
  d.deps.log = (m) => logs.push(m);
  d.deps.gh.removeLabel = async () => { throw new Error('HTTP 502'); };
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.deepEqual(r, { outcome: 'done', detail: 'https://github.com/x/y/pull/50' });
  assert.deepEqual(logs.filter((m) => m.includes('could not')), ['#1 could not remove agent:implement: HTTP 502', '#1 could not remove in-progress: HTTP 502']);
});
// Labels on the issue as GitHub would show them after the run.
const labelsAfter = (start, d) => {
  const on = new Set(start);
  const events = [...d.labelsAdded.map((x) => ['+', x]), ...d.labelsRemoved.map((x) => ['-', x])];
  for (const [op, x] of d.order ?? events) { const l = x.replace(/^\d+:/, ''); if (op === '+') on.add(l); else on.delete(l); }
  return [...on].sort();
};
const ordered = (d) => {
  d.order = [];
  const { addLabel, removeLabel } = d.deps.gh;
  d.deps.gh.addLabel = async (c, n, l) => { await addLabel(c, n, l); d.order.push(['+', l]); };
  d.deps.gh.removeLabel = async (c, n, l) => { await removeLabel(c, n, l); d.order.push(['-', l]); };
  return d;
};
test('a run ending in a pull request leaves only agent:done, added before the trigger goes', async () => {
  const d = ordered(fakes({ agent: [gate(90), work(), review()] }));
  assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
  assert.deepEqual(labelsAfter(issue.labels, d), ['agent:done']);
  const order = d.order.map(([op, l]) => `${op}${l}`);
  assert.ok(order.indexOf('+agent:done') < order.indexOf('-agent:implement'), order.join(' '));
});
test('a run ending in a draft leaves only agent:needs-human, added before the trigger goes', async () => {
  const d = ordered(fakes({ agent: [gate(90), work(), review()], changes: [{ status: 'M', path: 'test/unit/scoring.test.js' }] }));
  assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
  assert.deepEqual(labelsAfter(issue.labels, d), ['agent:needs-human']);
  const order = d.order.map(([op, l]) => `${op}${l}`);
  assert.ok(order.indexOf('+agent:needs-human') < order.indexOf('-agent:implement'), order.join(' '));
});
test('a stop without a pull request keeps agent:implement', async () => {
  for (const agent of [[gate(40)], [gate(90), work('incomplete', 'no')]]) {
    const d = ordered(fakes({ agent }));
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'parked');
    assert.deepEqual(labelsAfter(issue.labels, d), ['agent:implement', 'agent:needs-human']);
  }
  const d = ordered(fakes({ agent: [gate(90), work(), review()], checks: { ok: false, failed: 'npm test', output: 'x' } }));
  await runItem(issue, 'implement', d.deps, 4201);
  assert.ok(!d.labelsRemoved.includes('1:agent:implement'));
});
test('when adding the status label fails, agent:implement stays', async () => {
  for (const [status, changes] of [['agent:done', undefined], ['agent:needs-human', [{ status: 'M', path: 'test/unit/scoring.test.js' }]]]) {
    const d = fakes({ agent: [gate(90), work(), review()], changes });
    const addLabel = d.deps.gh.addLabel;
    d.deps.gh.addLabel = async (c, n, l) => { if (l === status) throw new Error('HTTP 502'); return addLabel(c, n, l); };
    await runItem(issue, 'implement', d.deps, 4201);
    assert.ok(!d.labelsRemoved.includes('1:agent:implement'), `${status}: ${d.labelsRemoved}`);
  }
});
test('a failed trigger removal after a pull request keeps the outcome and is logged', async () => {
  for (const changes of [undefined, [{ status: 'M', path: 'test/unit/scoring.test.js' }]]) {
    const d = fakes({ agent: [gate(90), work(), review()], changes }), logs = [];
    d.deps.log = (m) => logs.push(m);
    const removeLabel = d.deps.gh.removeLabel;
    d.deps.gh.removeLabel = async (c, n, l) => { if (l === 'agent:implement') throw new Error('HTTP 502'); return removeLabel(c, n, l); };
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50/);
    assert.deepEqual(logs.filter((m) => m.includes('could not')), ['#1 could not remove agent:implement: HTTP 502']);
    assert.ok(d.labelsRemoved.includes('1:agent:in-progress'));
  }
});
test('files still uncommitted after the leftovers are removed park', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  d.deps.ws.preparePush = async () => ({ refused: 'uncommitted', branch: 'factory/issue-1' }); // clean before the push, not after the leftovers went
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.deepEqual(r, { outcome: 'parked', detail: 'The agent left uncommitted changes in the worktree.' });
  assert.equal(d.checksRan, undefined);
  assert.deepEqual(d.pushed, []);
});
test('renderPrompt throws on a missing variable', () =>
  assert.throws(() => renderPrompt('gate', { number: 1 }), /missing/i));
test('renderPrompt fills variables and the shared rules', () => {
  const p = renderPrompt('gate', { number: 7, branch: 'factory/issue-7', title: 'T', body: 'B', comments: 'C', baseSha: 'b'.repeat(40) });
  assert.match(p, /issue #7/); assert.match(p, /factory\/issue-7/); assert.ok(!p.includes('{{'));
});
test('text from the issue cannot inject template variables', () => {
  const p = renderPrompt('gate', { number: 7, branch: 'b', title: 'T', body: 'see {{rules}} and {{nope}}', comments: '', baseSha: 'b'.repeat(40) });
  assert.ok(p.includes('see {{rules}} and {{nope}}'));
});
test('schemas require every field', () => {
  for (const s of Object.values(schemas)) assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
});
// Real bwrap, as in confine.test.mjs: skipped inside an agent's own sandbox, never in the factory's check run.
// On Windows the checks run unconfined (ADR 0014): `runs` runs there too, `real` (bwrap's own guarantees) does not.
const bwrapWorks = !WINDOWS && (() => { try { execFileSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const real = { skip: BWRAP_ONLY || (bwrapWorks ? false : 'bwrap probe failed on this machine') };
const runs = { skip: WINDOWS ? false : real.skip };
// The checks as node steps: npm is a batch file on Windows, which the factory does not start there.
const unit = (code) => ['node', ['-e', code]];
test('runChecks reports the first failing step with its output', runs, async () => {
  const dir = tempDir('factory-checks-');
  const failing = unit("console.log('BOOM-OUTPUT'); process.exit(1)");
  const r = await runChecks(dir, { ...config, ...scorePad, checks: [failing, unit('')] }, 4321);
  assert.equal(r.ok, false); assert.equal(r.failed, failing.flat().join(' ')); assert.match(r.output, /BOOM-OUTPUT/);
});
test('runChecks passes the port to the e2e run', runs, async () => {
  const dir = tempDir('factory-checks-');
  const checks = [unit(''), unit("process.exit(process.env.E2E_PORT === '4321' ? 0 : 1)")];
  assert.deepEqual(await runChecks(dir, { ...config, ...scorePad, checks }, 4321), { ok: true, failed: null, output: '' });
});
test('runTestFiles runs the command once per file and names the files whose run passed', runs, async () => {
  const dir = tempDir('factory-testfiles-');
  writeFileSync(join(dir, 'pass.test.mjs'), "import { test } from 'node:test';\ntest('p', () => {});\n");
  writeFileSync(join(dir, 'fail.test.mjs'), "import { test } from 'node:test';\ntest('f', () => { throw new Error('no'); });\n");
  const cfg = { ...config, ...scorePad, testFiles: [['node', ['--test', '{files}']]] };
  assert.deepEqual(await runTestFiles(dir, cfg, 4321, undefined, ['pass.test.mjs', 'fail.test.mjs']), { passed: ['pass.test.mjs'], timedOut: null });
});
test('runTestFiles runs without network', real, async () => {
  const dir = tempDir('factory-testfiles-');
  // Only the loopback device is there without network.
  writeFileSync(join(dir, 'net.test.mjs'), "import { test } from 'node:test';\nimport { networkInterfaces } from 'node:os';\ntest('n', () => { if (Object.keys(networkInterfaces()).some((k) => k !== 'lo')) throw new Error('network'); });\n");
  const cfg = { ...config, ...scorePad, testFiles: [['node', ['--test', '{files}']]] };
  assert.deepEqual((await runTestFiles(dir, cfg, 4321, undefined, ['net.test.mjs'])).passed, ['net.test.mjs']);
});
test('runTestFiles stops on a timeout and names the command', runs, async () => {
  const dir = tempDir('factory-testfiles-');
  const sleep = 'setTimeout(() => {}, Number(process.argv[1]) * 1000)'; // as sleep <seconds>; Windows has no sleep
  const cfg = { ...config, ...scorePad, checkTimeoutMin: 0.01, testFiles: [['node', ['-e', sleep, '{files}']]] };
  const r = await runTestFiles(dir, cfg, 4321, undefined, ['5', '0']);
  assert.deepEqual(r.passed, []);
  assert.equal(r.timedOut.failed, `node -e ${sleep} 5`);
  assert.match(r.timedOut.output, /timed out/);
});
// A failed check gets one fix session, a review, and the brakes and checks again; a second failure stops.
describe('a failed check starts a fix session', () => {
  const red = { ok: false, failed: 'npm test', output: 'AssertionError: RED-OUTPUT 1 !== 2' };
  const green = { ok: true, failed: null, output: '' };
  // The checks answer in turn; the last answer stays.
  const checksIn = (d, ...answers) => {
    d.checkRuns = 0;
    d.deps.runChecks = async () => answers[Math.min(d.checkRuns++, answers.length - 1)];
  };
  const sessions = (d) => d.agentCalls.map((a) => a.session);
  const pullRequest = pr();

  test('implement recovers: fix, review, checks again, and a pull request that says so', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), work(), review()] });
    checksIn(d, red, green);
    const logs = [];
    d.deps.log = (m) => logs.push(m);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.deepEqual(sessions(d), ['gate', 'implement', 'review', 'fix', 'review']);
    assert.equal(d.agentCalls[4].readOnly, true);
    assert.match(d.agentCalls[3].prompt, /`npm test` failed/);
    assert.match(d.agentCalls[3].prompt, /RED-OUTPUT/);
    assert.equal(d.checkRuns, 2);
    assert.deepEqual(d.pushed, ['factory/issue-1']);
    assert.equal(d.pushedSha, 'abc2'); // the fix's commit
    assert.ok(logs.includes('#1 checks failed, starting a fix session'));
    assert.match(d.opened[0].body, /The checks passed only after a fix session: `npm test` failed at first\./);
    assert.equal(d.opened[0].draft, false);
  });

  test('implement stops when the checks fail again after the fix', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), work(), review()] });
    checksIn(d, red);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /`npm test` failed when the factory ran the checks/);
    assert.deepEqual(sessions(d), ['gate', 'implement', 'review', 'fix', 'review']);
    assert.equal(d.checkRuns, 2);
    assert.deepEqual(d.pushed, []);
  });

  test('a held-out check failure stops at once', async () => {
    const d = fakes({ agent: [gate(90), work(), review()] });
    checksIn(d, { ...red, failed: 'node --test /held', heldOut: true });
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /A held-out check failed/);
    assert.deepEqual(sessions(d), ['gate', 'implement', 'review']);
  });

  test('refused held-out checks stop at once, with no fix session', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), work(), review()] });
    checksIn(d, { ok: false, failed: 'held-out checks', output: `heldOutDir ${resolve('/home/u/runs/t/held')} is inside the run folder (runDir /home/u/runs/t), which agents can read.` });
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.deepEqual(sessions(d), ['gate', 'implement', 'review']);
    assert.equal(d.checkRuns, 1);
    assert.deepEqual(d.pushed, []);
  });

  test('a check that timed out stops at once', async () => {
    const d = fakes({ agent: [gate(90), work(), review()] });
    checksIn(d, { ...red, timedOut: true });
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /`npm test` failed when the factory ran the checks/);
    assert.deepEqual(sessions(d), ['gate', 'implement', 'review']);
    assert.equal(d.checkRuns, 1);
  });

  test('a fix that commits nothing gets the checks once more, without a review', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), work()], noNewCommits: true });
    checksIn(d, red, green);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.deepEqual(sessions(d), ['gate', 'implement', 'review', 'fix']);
    assert.equal(d.checkRuns, 2);
  });

  test('a fix that cannot finish stops the run', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), work('incomplete', 'cannot see the cause')] });
    checksIn(d, red, green);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /could not fix the failed check `npm test`/);
    assert.match(r.detail, /cannot see the cause/);
    assert.deepEqual(d.pushed, []);
  });

  test('the brakes judge the fix commit again', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), ok({ status: 'complete', summary: 'Fixed.', detail: '' }), review()] });
    checksIn(d, red, green);
    const view = d.deps.ws.againstBase;
    // The fix adds an attribution line: the brakes stop it before the second check run.
    d.deps.ws.againstBase = async (dir, opts) => fakeView({
      ...(await view(dir, opts)),
      messages: async () => (d.agentCalls.length >= 4 ? ['Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>'] : ['Fix undo']),
    });
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.equal(d.checkRuns, 1);
    assert.deepEqual(d.pushed, []);
  });

  test('implement puts findings after the recovery under the note, and its test concerns make a draft', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), work(), ok({ verdict: 'findings', findings: ['the guard is still loose'], test_concerns: ['a test was weakened'] })] });
    checksIn(d, red, green);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.equal(d.agentCalls.length, 5); // no further fix
    assert.match(d.opened[0].body, /## Review findings after the fix[\s\S]*the guard is still loose/);
    assert.match(d.opened[0].body, /test concern from the review: a test was weakened/);
    assert.equal(d.opened[0].draft, true);
  });

  test('the fix session reports its test changes in the pull request', async () => {
    const d = fakes({ agent: [gate(90), work(), review(), ok({ status: 'complete', summary: 'Fixed.', detail: '', test_changes: [{ file: 'test/a.test.js', test: 'adds', reason: 'new message' }] }), review()] });
    checksIn(d, red, green);
    await runItem(issue, 'implement', d.deps, 4201);
    assert.match(d.opened[0].body, /## Tests changed[\s\S]*new message/);
  });

  // A fix session's answer that changed an existing test, and a pull request body the stage reads back.
  const fixWithTestChange = () => ok({ status: 'complete', summary: 'Fixed.', detail: '', test_changes: [{ file: 'test/a.test.js', test: 'adds', reason: 'new message' }] });
  const withBody = (d) => { d.deps.gh.pullRequestBody = async () => 'Closes #1\n\n## Checks\n\n- npm test'; };

  test('rework: the fix session reports its test changes in the pull request', async () => {
    const d = fakes({ agent: [work(), fixWithTestChange(), review()] });
    checksIn(d, red, green);
    withBody(d);
    const r = await runItem(pullRequest, 'review', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.equal(d.bodies.length, 1);
    assert.match(d.bodies[0], /## Tests changed[\s\S]*test\/a\.test\.js[\s\S]*new message[\s\S]*## Checks/);
  });

  test('merge: the fix session reports its test changes in the pull request', async () => {
    const d = fakes({ agent: [fixWithTestChange(), review()] });
    checksIn(d, red, green);
    withBody(d);
    const r = await runItem({ ...pullRequest, labels: ['agent:merge'] }, 'merge', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.equal(d.bodies.length, 1);
    assert.match(d.bodies[0], /## Tests changed[\s\S]*test\/a\.test\.js[\s\S]*new message[\s\S]*## Checks/);
  });

  test('rework recovers and posts that the checks passed only after a fix', async () => {
    const d = fakes({ agent: [work(), work(), review()] });
    checksIn(d, red, green);
    const r = await runItem(pullRequest, 'review', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.deepEqual(sessions(d), ['rework', 'fix', 'review']);
    assert.deepEqual(d.pushed, ['factory/issue-1']);
    assert.match(d.comments.at(-1), /checks passed only after a fix session: `npm test` failed at first\./);
  });

  test('rework posts the findings of the review after the fix, and its test concerns make a draft', async () => {
    const d = fakes({ agent: [work(), work(), ok({ verdict: 'findings', findings: ['still loose'], test_concerns: ['weakened'] })] });
    checksIn(d, red, green);
    const r = await runItem(pullRequest, 'review', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.equal(d.agentCalls.length, 3);
    assert.ok(d.comments.some((c) => /checks passed only after a fix session/.test(c) && c.includes('still loose')));
    assert.deepEqual(d.drafts, [true]);
    assert.match(d.comments.at(-1), /test concern from the review: weakened/);
  });

  test('rework stops when the checks fail twice', async () => {
    const d = fakes({ agent: [work(), work(), review()] });
    checksIn(d, red);
    const r = await runItem(pullRequest, 'review', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /`npm test` failed when the factory ran the checks/);
    assert.deepEqual(d.pushed, []);
  });

  test('merge recovers and says so', async () => {
    const d = fakes({ agent: [work(), review()] });
    checksIn(d, red, green);
    const r = await runItem({ ...pullRequest, labels: ['agent:merge'] }, 'merge', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.deepEqual(sessions(d), ['fix', 'review']);
    assert.deepEqual(d.pushed, ['factory/issue-1']);
    assert.ok(d.comments.some((c) => /checks passed only after a fix session/.test(c)));
  });

  test('merge: test concerns from the review after the fix make the pull request a draft', async () => {
    const d = fakes({ agent: [work(), ok({ verdict: 'clean', findings: [], test_concerns: ['weakened'] })] });
    checksIn(d, red, green);
    const r = await runItem({ ...pullRequest, labels: ['agent:merge'] }, 'merge', d.deps, 4201);
    assert.equal(r.outcome, 'done');
    assert.deepEqual(d.drafts, [true]);
    assert.match(d.comments.at(-1), /The merge was pushed, but the branch changes files you should check, so the pull request is now a draft/);
    assert.match(d.comments.at(-1), /test concern from the review: weakened/);
  });

  test('merge stops when the checks fail twice', async () => {
    const d = fakes({ agent: [work(), review()] });
    checksIn(d, red);
    const r = await runItem({ ...pullRequest, labels: ['agent:merge'] }, 'merge', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.deepEqual(d.pushed, []);
  });
});

test('runChecks says when a check timed out', async () => {
  const confined = async () => ({ code: 124, stdout: 'slow', stderr: '', timedOut: true });
  const r = await runChecks('/w', { ...config, ...scorePad }, 4321, undefined, { confined });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.match(r.output, /timed out/);
  const failing = async () => ({ code: 1, stdout: 'no', stderr: '', timedOut: false });
  assert.equal((await runChecks('/w', { ...config, ...scorePad }, 4321, undefined, { confined: failing })).timedOut, undefined);
});

// The factory's own steps are timed into the issue's log folder, so runs can be compared.
describe('step times', () => {
  const lines = (root) => readFileSync(join(root, 'logs', 'issue-1', 'steps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  test('setup and the checks are appended to steps.jsonl with start, duration and result', async () => {
    const root = tempDir('factory-steps-');
    const d = fakes({ agent: [gate(90), work(), review()] });
    d.deps.ws = { ...d.deps.ws, paths: fakeWorkspace({}, root).paths };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    const steps = lines(root);
    assert.deepEqual(steps.map((s) => [s.step, s.ok]), [['setup', true], ['checks', true], ['auto-merge', true]]);
    assert.equal(steps[0].stage, 'implement'); // the setup step names the run's stage, for the history
    for (const s of steps) {
      const more = { setup: ['stage'], checks: ['commands', 'heldOut', 'failed'], 'auto-merge': ['result'] }[s.step] ?? [];
      assert.deepEqual(Object.keys(s), ['step', 'start', 'ms', 'ok', ...more]);
      assert.ok(Number.isInteger(s.ms) && s.ms >= 0);
      assert.ok(!Number.isNaN(Date.parse(s.start)));
    }
  });

  test('a failed check, the testFiles run and the wait for a check slot are timed too', async () => {
    const root = tempDir('factory-steps-');
    const d = fakes({ agent: [gate(90), work(), review(), work(), review()] });
    d.deps.ws = { ...d.deps.ws, paths: fakeWorkspace({}, root).paths, testsOnBase: async (dir, sha, dirs, run) => { await run(['test/a.test.js']); return { passed: [], timedOut: null }; } };
    d.deps.cfg = { ...d.deps.cfg, testFiles: [['node', ['--test', '{files}']]] };
    d.deps.runTestFiles = async () => ({ passed: [], timedOut: null });
    let n = 0;
    d.deps.runChecks = async () => (n++ ? { ok: true, failed: null, output: '' } : { ok: false, failed: 'npm test', output: 'x' });
    d.deps.checkSlots = async (fn, onWait) => { onWait(); return fn(); };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(lines(root).map((s) => [s.step, s.ok]), [
      ['setup', true], ['check slot', true], ['checks', false], ['check slot', true], ['checks', true], ['check slot', true], ['testFiles', true], ['auto-merge', true],
    ]);
  });

  test('the checks step names the checks as run and the one that failed', async () => {
    const root = tempDir('factory-steps-');
    const d = fakes({ agent: [gate(90), work(), review(), work(), review()] });
    d.deps.ws = { ...d.deps.ws, paths: fakeWorkspace({}, root).paths };
    d.deps.cfg = { ...d.deps.cfg, checks: [['npm', ['test']], ['npm', ['run', 'lint']]] };
    let n = 0;
    d.deps.runChecks = async () => (n++ ? { ok: true, failed: null, output: '' } : { ok: false, failed: 'npm run lint', output: 'x' });
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    const checks = lines(root).filter((s) => s.step === 'checks');
    assert.deepEqual(checks.map((s) => [s.commands, s.heldOut, s.failed]), [
      [['npm test', 'npm run lint'], 0, 'npm run lint'], [['npm test', 'npm run lint'], 0, null],
    ]);
  });

  test('held-out checks are counted on the checks step, their commands kept out', async () => {
    const root = tempDir('factory-steps-');
    const d = fakes({ agent: [gate(90), work(), review()] });
    d.deps.ws = { ...d.deps.ws, paths: fakeWorkspace({}, root).paths };
    d.deps.cfg = { ...d.deps.cfg, checks: [['npm', ['test']]], heldOutChecks: [['node', ['--test', '{heldOut}/a.test.js']], ['sh', ['{heldOut}/b.sh']]] };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    const text = readFileSync(join(root, 'logs', 'issue-1', 'steps.jsonl'), 'utf8');
    const checks = lines(root).find((s) => s.step === 'checks');
    assert.deepEqual([checks.commands, checks.heldOut], [['npm test'], 2]);
    assert.ok(!text.includes('heldOut}') && !text.includes('b.sh'), text);
  });

  test('the testFiles step counts the files run on the base, those that passed and those that timed out', async () => {
    const root = tempDir('factory-steps-');
    const d = fakes({ agent: [gate(90), work(), review()] });
    const files = ['test/a.test.js', 'test/b.test.js', 'test/c.test.js', 'test/helpers.js'];
    d.deps.ws = { ...d.deps.ws, paths: fakeWorkspace({}, root).paths, testsOnBase: async (dir, sha, dirs, run) => run(files) };
    d.deps.cfg = { ...d.deps.cfg, testFiles: [['node', ['--test', '{files}']]] };
    d.deps.runTestFiles = async (dir, cfg, port, gitDir, [file]) => (file.endsWith('a.test.js') ? { passed: [file], timedOut: null }
      : file.endsWith('b.test.js') ? { passed: [], timedOut: { failed: 'node', output: '' } } : { passed: [], timedOut: null });
    await runItem(issue, 'implement', d.deps, 4201);
    const step = lines(root).find((s) => s.step === 'testFiles');
    assert.deepEqual([step.files, step.passed, step.timedOut], [3, 1, 1]);
  });

  test('a step time that cannot be written does not stop the run', async () => {
    const root = tempDir('factory-steps-');
    writeFileSync(join(root, 'logs'), 'a file where the folder should be');
    const d = fakes({ agent: [gate(90), work(), review()] });
    d.deps.ws = { ...d.deps.ws, paths: fakeWorkspace({}, root).paths };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
  });
});

test('a park without commits does not point to a branch', async () => {
  const d = fakes({ agent: [gate(5, ['What?'])], messages: [] });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.ok(!d.comments[0].includes('factory/issue-1'));
});
test('a park with commits names the local branch', async () => {
  const d = fakes({ agent: [gate(90), work()], checks: { ok: false, failed: 'npm test', output: 'x' } });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.ok(d.comments[0].includes("factory's local branch `factory/issue-1`"));
});
test('a park with commits reads the clone\'s base, without network', async () => {
  const d = fakes({ agent: [gate(90), work()], checks: { ok: false, failed: 'npm test', output: 'x' } });
  const view = d.deps.ws.againstBase, asked = [];
  d.deps.ws.againstBase = async (dir, opts) => { asked.push(opts?.local ?? false); return view(dir, opts); };
  await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(asked.at(-1), true);
  assert.ok(d.comments[0].includes("factory's local branch `factory/issue-1`"));
});
test('each check asks for the base once and reads only against that base', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  const view = d.deps.ws.againstBase, events = [];
  let n = 0;
  d.deps.ws.againstBase = async (dir, opts) => {
    const sha = String(++n).repeat(40), v = await view(dir, opts);
    events.push(['ask', sha, opts?.local ?? false]);
    const read = (k) => async (...a) => { events.push(['read', sha]); return v[k](...a); };
    return { sha, changes: read('changes'), diff: read('diff'), patches: read('patches'), messages: read('messages') };
  };
  assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
  // Before setup, the "no changes" check after implement, before the push: never the clone's ref.
  assert.deepEqual(events.filter(([e]) => e === 'ask').map(([, , local]) => local), [false, false, false]);
  let current = null;
  for (const [e, sha] of events) if (e === 'ask') current = sha; else assert.equal(sha, current, 'a read used an earlier base');
});
test('dependencies are installed in the worktree before the first agent session', async () => {
  const d = fakes({ agent: [gate(5, ['What?'])] });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.deepEqual(d.installs, [{ cmd: 'npm ci', cwd: inRoot('worktrees', 'issue-1'), agentCallsSoFar: 0, gitDir: inRoot('repo', '.git') }]);
});
test('a failed npm ci parks before any agent session', async () => {
  const d = fakes({ install: { code: 1, stdout: '', stderr: 'npm ERR! lockfile out of sync' } });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.agentCalls.length, 0);
  assert.ok(d.comments[0].includes('lockfile out of sync'));
});
test('runItem leaves park logging to the loop', async () => {
  const d = fakes({ agent: [gate(5, ['What?'])] });
  const logs = []; d.deps.log = (m) => logs.push(m);
  await runItem(issue, 'implement', d.deps, 4201);
  assert.ok(!logs.some((l) => l.includes('parked')), logs.join('\n'));
});
test('rework with no new commits posts the agent\'s answer and finishes without pushing', async () => {
  const d = fakes({ agent: [work('complete')], noNewCommits: true });
  const r = await runItem(pr(), 'review', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.deepEqual(d.pushed, []);
  assert.ok(d.comments.some((c) => c.includes('Changed the undo guard.')), d.comments.join('\n'));
  assert.ok(d.labelsRemoved.includes('4:agent:review'));
  assert.ok(!d.labelsAdded.includes('4:agent:needs-human'));
});
test('a rework whose checks fail can be retried and still gets your comments', async () => {
  // The first run: the rework, then the fix session and review a failed check starts; the checks fail again.
  const d = fakes({ agent: [work(), work(), review(), work()], checks: { ok: false, failed: 'npm test', output: 'boom' } });
  const item = { ...pr(), headSha: 'p0' };
  assert.equal((await runItem(item, 'review', d.deps, 4201)).outcome, 'parked');
  assert.deepEqual(d.pushed, []);
  assert.ok(!d.comments.some((c) => c.includes('Changed the undo guard.')), 'the answer waits for the push');
  // The retry sees what the first run posted, after your comment.
  const retry = { ...item, comments: [...item.comments, ...d.comments.map((body) => ({ author: 'dennis-brutski', body, at: '2026-11-01T12:00:00Z' }))] };
  d.deps.runChecks = async () => ({ ok: true, failed: null, output: '' });
  const r = await runItem(retry, 'review', d.deps, 4201);
  assert.equal(r.outcome, 'done', r.detail);
  assert.match(d.agentCalls[3].prompt, /also handle redo/);
  assert.deepEqual(d.pushed, ['factory/issue-1']);
  assert.ok(d.comments.some((c) => c.includes('Changed the undo guard.')));
});
test('the rework answer is posted after the push', async () => {
  const d = fakes({ agent: [work()] }), order = [];
  const push = d.deps.ws.push, comment = d.deps.gh.comment;
  d.deps.ws.push = async (...a) => { order.push('push'); return push(...a); };
  d.deps.gh.comment = async (c, n, b) => { order.push('comment'); return comment(c, n, b); };
  assert.equal((await runItem(pr(), 'review', d.deps, 4201)).outcome, 'done');
  assert.deepEqual(order, ['push', 'comment']);
});
test('rework on an already flagged branch is checked only for what the rework changed', async () => {
  const d = fakes({ agent: [work()], changes: [{ status: 'M', path: 'test/unit/backup.test.js' }], reworkChanges: [{ status: 'M', path: 'src/state.js' }] });
  const r = await runItem(pr(), 'review', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.deepEqual(d.drafts, []);
  assert.deepEqual(d.pushed, ['factory/issue-1']);
  assert.ok(d.comments.some((c) => c.includes('Changed the undo guard.')));
});
test('rework that restores a protected file to its base state is not flagged', async () => {
  const d = fakes({ agent: [work()], changes: [{ status: 'M', path: 'src/state.js' }], reworkChanges: [{ status: 'M', path: 'test/unit/backup.test.js' }] });
  const r = await runItem(pr(), 'review', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.deepEqual(d.drafts, []);
});
test('a parked pull request with only factory comments since the push does not rework', async () => {
  const d = fakes({ agent: [] });
  const r = await runItem(pr([{ author: 'dennis-brutski', body: '🏭 **Factory stopped (review).**', at: T2 }]), 'review', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.agentCalls.length, 0);
});

const workflow = [{ status: 'M', path: '.github/workflows/ci.yml' }];
/** @type {[string, typeof issue, string, () => object[]][]} */
const workflowStages = [
  ['implement', issue, 'implement', () => [gate(90), work(), review()]],
  ['review', pr(), 'review', () => [work()]],
  ['merge', { ...pr(), labels: ['agent:merge'] }, 'merge', () => []],
];
for (const [name, item, stage, agent] of workflowStages) {
  test(`${name}: a workflow change parks before checks and push`, async () => {
    const d = fakes({ agent: agent(), changes: workflow, diff: '+  run: curl evil' });
    const r = await runItem(item, stage, d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.deepEqual(d.pushed, []);
    assert.equal(d.checksRan, undefined);
    assert.ok(d.comments.at(-1).includes('did not push') && d.comments.at(-1).includes('.github/workflows/ci.yml'), d.comments.at(-1));
    assert.ok(d.comments.at(-1).includes('curl evil'));
  });
}
test('the pull request names the checks the factory ran', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.match(d.opened[0].body, /`npm test`, `npm run e2e` — all passed/);
});
test('agent sessions get the target environment with their port', async () => {
  const d = fakes({ agent: [gate(5, ['What?'])] });
  await runItem(issue, 'implement', d.deps, 4207);
  assert.equal(d.agentCalls[0].port, 4207);
});
const allVars = { number: 7, branch: 'factory/issue-7', base: 'main', title: 'T', body: 'B', comments: 'C', findings: 'F', baseSha: 'b'.repeat(40) };
const gradle = { checks: [['gradle', ['test']], ['gradle', ['lint']]], protectedFiles: ['build.gradle'], testDirs: ['src/test/'] };
test("prompts name the target's checks and protected files, nothing npm-specific", () => {
  for (const name of ['gate', 'implement', 'review', 'fix', 'rework', 'merge', 'explore']) {
    const p = renderPrompt(name, allVars, gradle);
    assert.doesNotMatch(p, /npm|e2e|playwright/i, name);
    assert.match(p, /`build\.gradle`/, name);
    assert.match(p, /`AGENTS\.md`/, name);
    assert.match(p, /src\/test\//, name);
  }
  for (const name of ['implement', 'fix', 'rework', 'merge']) assert.match(renderPrompt(name, allVars, gradle), /- `gradle test`\n- `gradle lint`/, name);
});
test("the score pad's prompts keep naming its checks", () => {
  assert.match(renderPrompt('implement', allVars, { ...config, ...scorePad }), /- `npm test`\n- `npm run e2e`/);
});
test('a detached HEAD parks before checks and push', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], detached: true });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(d.pushed, []);
  assert.equal(d.checksRan, undefined);
  assert.match(d.comments.at(-1), /not on its branch/);
});
test('the commit that was checked is the one pushed', async () => {
  const d = fakes({ agent: [gate(90), work(), review()] });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(d.pushedSha, 'abc1');
});
test('a changed .git link after an agent session parks and never pushes', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], gitLinkChanged: true });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(d.pushed, []);
  assert.match(d.comments.at(-1), /\.git link/);
});
test('a changed clone config after an agent session parks and never pushes', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], configChanged: true });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.deepEqual(d.pushed, []);
  assert.match(d.comments.at(-1), /credential\.helper/);
});
// That the real workspace checks before every git command: test/workspace-guard.test.mjs.
test('a worktree left dirty by a killed run parks explore before the first session, saying so', async () => {
  const d = fakes({ agent: [explore(true, true)], clean: false });
  const r = await runItem(issue, 'explore', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.agentCalls.length, 0);
  assert.match(d.comments[0], /uncommitted changes/);
  assert.match(d.comments[0], /worktrees[\\/]issue-1/);
});
// An implement run keeps what a stopped run left as a commit, before the base merge and setup, and goes on.
function dirtyImplement(o = {}) {
  const d = fakes({ agent: [gate(90), work(), review()], ...o });
  const logs = [], order = [];
  let dirty = true;
  d.deps.log = (m) => logs.push(m);
  d.deps.ws.isClean = async () => !dirty;
  d.deps.ws.keepLeftovers = async () => { order.push('keep'); dirty = false; return 'f00dfeed'.repeat(5); };
  d.deps.ws.mergeBase = async () => { order.push('merge'); return 'clean'; };
  const setup = d.deps.runSetup;
  d.deps.runSetup = async (...a) => { order.push('setup'); return setup(...a); };
  return { d, logs, order };
}
test('an implement run on a dirty worktree commits the left work first, then runs the gate', async () => {
  const { d, logs, order } = dirtyImplement();
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.deepEqual(order, ['keep', 'merge', 'setup']);
  assert.equal(d.agentCalls[0].session, 'gate');
  assert.ok(logs.includes('#1 kept uncommitted work from a stopped run as f00dfee'));
  assert.deepEqual(d.pushed, ['factory/issue-1']);
});
test('the implement session is told the kept commit is unfinished work from a stopped run', async () => {
  const { d } = dirtyImplement();
  await runItem(issue, 'implement', d.deps, 4201);
  const [g, impl] = d.agentCalls;
  assert.match(impl.prompt, /## Why the last run stopped/);
  assert.match(impl.prompt, /Commit f00dfee is unfinished work from a stopped run/);
  assert.match(impl.prompt, /not trust/);
  assert.doesNotMatch(g.prompt, /unfinished work from a stopped run/); // the gate judges fresh
});
test('the note on kept work comes next to the last stop reason', async () => {
  const { d } = dirtyImplement();
  const item = { ...issue, comments: [{ author: 'dennis-brutski', body: stopped('implement', 'The implement session failed: usage limit', 'agent:needs-human', null, 'agent:review'), at: T2 }] };
  await runItem(item, 'implement', d.deps, 4201);
  const impl = d.agentCalls[1];
  assert.match(impl.prompt, /usage limit/);
  assert.match(impl.prompt, /unfinished work from a stopped run/);
});
test('the note names the kept commit by its sha, not as the newest: the base merge comes after it', async () => {
  const { d, order } = dirtyImplement();
  let head = 'f00dfeed'.repeat(5);
  d.deps.ws.mergeBase = async () => { order.push('merge'); head = 'beefcafe'.repeat(5); return 'clean'; };
  d.deps.ws.headInfo = async () => ({ sha: head });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.deepEqual(order, ['keep', 'merge', 'setup']);
  const impl = d.agentCalls[1];
  assert.match(impl.prompt, /Commit f00dfee is unfinished work from a stopped run/);
  assert.doesNotMatch(impl.prompt, /newest commit/);
});
test('an implement run whose tree has only sandbox leftovers makes no commit and says nothing', async () => {
  const { d, logs } = dirtyImplement();
  d.deps.ws.keepLeftovers = async () => null;
  d.deps.ws.isClean = async () => true;
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.ok(!logs.some((l) => /kept uncommitted work/.test(l)));
  assert.doesNotMatch(d.agentCalls[1].prompt, /unfinished work from a stopped run/);
});
test('an implement run parks as before when the tree is still dirty after undoing a half-done merge', async () => {
  const d = fakes({ agent: [gate(90)], clean: false });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'parked');
  assert.equal(d.agentCalls.length, 0);
  assert.match(d.comments[0], /uncommitted changes/);
  assert.match(d.comments[0], /worktrees[\\/]issue-1/);
});
// A merge session stopped at the usage limit leaves the base merge half done: the retry undoes it and merges again after setup.
for (const [stage, item, sessions, outcome] of /** @type {[string, typeof issue, ReturnType<typeof ok>[], string][]} */ ([
  ['implement', issue, [gate(90), work(), review()], 'done'],
  ['explore', { ...issue, labels: ['agent:explore'] }, [explore(true, true)], 'promoted'],
])) {
  test(`a ${stage} run on a half-done base merge undoes it and resolves the conflict again, without a park`, async () => {
    const d = fakes({ agent: [work(), ...sessions] });
    const order = [];
    let merging = true;
    d.deps.ws.isClean = async () => !merging;
    d.deps.ws.keepLeftovers = async () => { order.push('keep'); return null; }; // a half-done merge is left as it is
    d.deps.ws.abortMerge = async () => { order.push('abort'); merging = false; };
    d.deps.ws.mergeBase = async () => { order.push('merge'); merging = true; return 'conflict'; };
    d.deps.ws.mergeResolved = async () => { merging = false; return true; };
    const setup = d.deps.runSetup;
    d.deps.runSetup = async (...a) => { order.push('setup'); return setup(...a); };
    const r = await runItem(item, stage, d.deps, 4201);
    assert.equal(r.outcome, outcome, r.detail);
    assert.ok(!d.labelsAdded.includes('1:agent:needs-human'));
    assert.deepEqual(order, [...(stage === 'implement' ? ['keep'] : []), 'abort', 'merge', 'abort', 'setup', 'merge']);
    assert.equal(d.agentCalls[0].session, 'merge');
  });
}
test('a branch that already changes a protected file parks before setup, in every stage', async () => {
  /** @type {[typeof issue, string][]} */
  const runs = [[issue, 'explore'], [issue, 'implement'], [pr(), 'review'], [pr(), 'merge']];
  for (const [item, stage] of runs) {
    const d = fakes({ setupChanges: [{ status: 'M', path: 'package-lock.json' }, { status: 'M', path: 'src/state.js' }] });
    const r = await runItem(item, stage, d.deps, 4201);
    assert.equal(r.outcome, 'parked', stage);
    assert.equal(d.installs.length, 0, stage);
    assert.equal(d.agentCalls.length, 0, stage);
    assert.match(d.comments[0], /The branch changes protected files, so the factory did not run setup with network on it:\n- protected file changed: package-lock\.json\nReview them in `.*worktrees[\\/]issue-1`; to go ahead, merge or revert them, then remove the label\./, stage);
  }
});
test('a changed existing test does not stop setup: tests do not run there', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], setupChanges: [{ status: 'M', path: 'test/unit/scoring.test.js' }] });
  await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(d.installs.length, 1);
});
test('a branch without protected changes runs setup as before', async () => {
  const d = fakes({ agent: [gate(90), work(), review()], setupChanges: [{ status: 'M', path: 'src/state.js' }] });
  const r = await runItem(issue, 'implement', d.deps, 4201);
  assert.equal(r.outcome, 'done');
  assert.equal(d.installs.length, 1);
  assert.equal(d.installs[0].agentCallsSoFar, 0);
});

// With autoMerge on, a small, simple, cleanly reviewed implement run hands its pull request to GitHub's auto-merge.
describe('automerge', () => {
  const T = '2026-11-01T10:00:00Z';
  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };
  const pullRequestItem = { ...issue, number: 50, kind: 'pr', labels: ['agent:review'], labelEvents: [{ label: 'agent:review', actor: 'dennis-brutski', at: T }],
    comments: [{ author: 'dennis-brutski', body: 'Rename it.', at: '2026-11-01T11:00:00Z' }], headRef: 'factory/issue-7', headRepo: 'x/y' };
  const gate = (difficulty = 'simple') => ({ confidence: 90, questions: [], difficulty, files: ['src/a.js'] });
  const work = ok({ status: 'complete', summary: 'Changed undo.', detail: '' });
  const clean = ok({ verdict: 'clean', findings: [] });
  const findings = ok({ verdict: 'findings', findings: ['Missing test for redo'] });

  /** @param {{ sessions?: object[], autoMerge?: boolean, size?: { additions: number, deletions: number }, mergeFails?: string | null, protectedChange?: boolean, existing?: object | null, heldOut?: boolean, testFiles?: boolean }} [opts] */
  function deps({ sessions, autoMerge = true, size = { additions: 30, deletions: 10 }, mergeFails = null, protectedChange = false, existing = null, heldOut = true, testFiles = true } = {}) {
    const calls = [], comments = [], labels = [], seen = [], posted = [];
    const held = { ...(heldOut ? { heldOutDir: '/held-out/web-app', heldOutChecks: [['node', ['--test', '{heldOut}/']]] } : {}),
      ...(testFiles ? { testFiles: [['node', ['--test', '{files}']]] } : {}) };
    const queue = [...sessions];
    let commits = 0;
    const d = {
      cfg: { ...config, ...scorePad, ...held, target: 'web-app', autoMerge }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => {
        seen.push(a.prompt.match(/<!-- session: (\w+) -->/)[1]);
        if (!a.readOnly) commits++;
        return queue.shift() ?? { ok: false, reason: 'no more scripted sessions' };
      },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async (c, n, l) => { labels.push(l); }, removeLabel: async () => {},
        comment: async (c, n, body) => { comments.push(body); posted.push([n, body]); },
        findPullRequest: async () => existing,
        openPullRequest: async (c, a) => { calls.push(['open', a.draft]); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
        pullRequestSize: async (c, n) => { calls.push(['size', n]); return size; },
        autoMerge: async (c, n) => { calls.push(['merge', n]); if (mergeFails) throw new Error(mergeFails); },
      }),
      ws: fakeWorkspace({
        headInfo: async () => ({ sha: `abc${commits}` }),
        againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: protectedChange ? 'package.json' : 'src/state.js' }] }),
      }),
    };
    return { d, calls, comments, labels, seen, posted };
  }

  const merges = (x) => x.calls.filter((c) => c[0] === 'merge');

  test('all five hold: the pull request is handed to auto-merge and a comment says why', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean] });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), [['merge', 50]]);
    const note = x.comments.find((b) => b.startsWith('🏭 **Auto-merge**'));
    assert.ok(note, x.comments.join('\n---\n'));
    assert.match(note, /simple/);
    assert.match(note, /review clean/);
    assert.match(note, /40 lines/);
    assert.match(note, /not a draft/);
    assert.match(note, /https:\/\/github\.com\/x\/y\/pull\/50/);
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50 \(handed to auto-merge\)$/);
  });

  test('a pull request handed to auto-merge gets a comment that says why, and the issue keeps today\'s comment', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean] });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.posted.filter(([n]) => n === 50), [[50, autoMergedOnPull({ reviewed: 'clean', lines: 40 })]]);
    assert.deepEqual(x.posted.filter(([, b]) => b.startsWith('🏭 **Auto-merge**') && b.includes('was handed to auto-merge')),
      [[7, autoMerged('https://github.com/x/y/pull/50', { reviewed: 'clean', lines: 40 })]]);
  });

  test('a failed merge call posts nothing on the pull request', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean], mergeFails: 'not allowed' });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.posted.filter(([n]) => n === 50), []);
    assert.ok(x.posted.some(([n, b]) => n === 7 && b.startsWith('🏭 **Auto-merge did not start**')));
  });

  test('a target without held-out checks is not auto-merged, and the log line says why', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean], heldOut: false });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50 \(not auto-merged: no held-out checks\)$/);
    assert.ok(!x.comments.some((b) => b.includes('Auto-merge')));
  });

  test('a target without testFiles is not auto-merged, and the log line says why', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean], testFiles: false });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50 \(not auto-merged: no tests run on the base \(testFiles unset\)\)$/);
    assert.ok(!x.comments.some((b) => b.includes('Auto-merge')));
  });

  test('an empty heldOutChecks list counts as none', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean] });
    x.d.cfg.heldOutChecks = [];
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /\(not auto-merged: no held-out checks\)$/);
  });

  test('a pull request with tests that pass without the change is not auto-merged, and the log line says why', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean] });
    x.d.cfg = { ...x.d.cfg, testFiles: [['node', ['--test', '{files}']]] };
    x.d.ws.testsOnBase = async (dir, sha, testDirs, run) => run(['test/undo.test.js']);
    x.d.runTestFiles = async () => ({ passed: ['test/undo.test.js'], timedOut: null });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50 \(not auto-merged: tests pass without the change\)$/);
  });

  test('a normal issue is not auto-merged, and the log line says why', async () => {
    const x = deps({ sessions: [ok(gate('normal')), work, clean] });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50 \(not auto-merged: not simple \(normal\)\)$/);
    assert.ok(!x.comments.some((b) => b.includes('Auto-merge')));
  });

  test('100 lines or more is not auto-merged', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean], size: { additions: 60, deletions: 40 } });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /\(not auto-merged: 100 lines changed, needs fewer than 100\)$/);
    assert.ok(!x.comments.some((b) => b.includes('Auto-merge')));
  });

  test('a draft is not auto-merged', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean], protectedChange: true });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'parked'); // as today: a draft parks
    assert.deepEqual(x.calls.filter((c) => c[0] !== 'open'), []);
  });

  test('a pull request left a draft by an earlier run is not auto-merged, and the log line says so', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean], existing: { number: 50, url: 'https://github.com/x/y/pull/50', isDraft: true } });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /\(not auto-merged: draft\)$/);
    assert.ok(!x.comments.some((b) => b.includes('Auto-merge')));
  });

  test('a review whose findings come back after the fix is not auto-merged; the pull request still opens', async () => {
    const x = deps({ sessions: [ok(gate()), work, findings, ok({ status: 'complete', summary: 'Fixed.', detail: '' }), findings] });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.seen, ['gate', 'implement', 'review', 'fix', 'review']);
    assert.deepEqual(x.calls.filter((c) => c[0] === 'open'), [['open', false]]);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /\(not auto-merged: review not clean after the fix\)$/);
    assert.ok(!x.labels.includes('agent:needs-human'));
  });

  test('findings, a fix, then a clean second review: auto-merged', async () => {
    const x = deps({ sessions: [ok(gate()), work, findings, ok({ status: 'complete', summary: 'Fixed.', detail: '' }), clean] });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.seen, ['gate', 'implement', 'review', 'fix', 'review']);
    assert.deepEqual(merges(x), [['merge', 50]]);
    assert.match(x.comments.find((b) => b.startsWith('🏭 **Auto-merge**')), /review clean after fix/);
  });

  test('a findings verdict with no findings is not a clean review', async () => {
    const x = deps({ sessions: [ok(gate()), work, ok({ verdict: 'findings', findings: [] })] });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /\(not auto-merged: review not clean\)$/);
  });

  test('autoMerge off: a second review, no size or merge call, the log line as before', async () => {
    const x = deps({ autoMerge: false, sessions: [ok(gate()), work, findings, ok({ status: 'complete', summary: 'Fixed.', detail: '' }), clean] });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.seen, ['gate', 'implement', 'review', 'fix', 'review']);
    assert.deepEqual(x.calls, [['open', false]]);
    assert.equal(r.detail, 'https://github.com/x/y/pull/50');
  });

  test('autoMerge off: findings after the fix go into a ready pull request body as a note, with no second fix', async () => {
    const x = deps({ autoMerge: false, sessions: [ok(gate()), work, findings, ok({ status: 'complete', summary: 'Fixed.', detail: '' }),
      ok({ verdict: 'findings', findings: ['src/state.js: redo still breaks'] })] });
    let body = null;
    x.d.gh.openPullRequest = async (c, a) => { x.calls.push(['open', a.draft]); body = a.body; return { number: 50, url: 'https://github.com/x/y/pull/50' }; };
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.seen, ['gate', 'implement', 'review', 'fix', 'review']);
    assert.deepEqual(x.calls, [['open', false]]);
    assert.match(body, /## Review findings after the fix\n\n- src\/state\.js: redo still breaks\n/);
    assert.ok(!x.labels.includes('agent:needs-human'));
  });

  test('autoMerge unset counts as off', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean] });
    delete x.d.cfg.autoMerge;
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.deepEqual(x.calls, [['open', false]]);
    assert.equal(r.detail, 'https://github.com/x/y/pull/50');
  });

  test('a failed merge call is reported in a comment, and the run still ends done', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean], mergeFails: 'gh pr merge failed: Auto merge is not allowed for this repository' });
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.ok(!x.labels.includes('agent:needs-human'));
    assert.ok(x.labels.includes('agent:done'));
    const note = x.comments.find((b) => b.includes('Auto merge is not allowed'));
    assert.ok(note, x.comments.join('\n---\n'));
    assert.ok(note.startsWith('🏭'));
    assert.ok(!note.startsWith('🏭 **Auto-merge**'), 'stats must not count a failed hand-over');
    assert.match(note, /merge it by hand/i);
    assert.match(r.detail, /\(not auto-merged: the merge call failed\)$/);
  });

  test('if the size cannot be read, it is not auto-merged and the run still ends done', async () => {
    const x = deps({ sessions: [ok(gate()), work, clean] });
    x.d.gh.pullRequestSize = async () => { throw new Error('gh pr view failed: boom'); };
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(merges(x), []);
    assert.match(r.detail, /\(not auto-merged: could not read its size: gh pr view failed: boom\)$/);
  });

  // The cockpit's History shows what became of auto-merge from the run's auto-merge step in steps.jsonl.
  /** @param {ReturnType<typeof deps>} x @returns {Promise<any[]>} the auto-merge steps the run wrote */
  async function autoMergeSteps(x) {
    const root = tempDir('factory-automerge-step-');
    x.d.ws = { ...x.d.ws, paths: fakeWorkspace({}, root).paths };
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    return readFileSync(join(root, 'logs', 'issue-7', 'steps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      .filter((s) => s.step === 'auto-merge');
  }

  test('a pull request handed to auto-merge records an ok auto-merge step that says so', async () => {
    const steps = await autoMergeSteps(deps({ sessions: [ok(gate()), work, clean] }));
    assert.deepEqual(steps.map((s) => [s.ok, s.result]), [[true, 'handed to auto-merge']]);
  });

  test('a refusal records an ok auto-merge step with the reason: a refusal is not a failure', async () => {
    const steps = await autoMergeSteps(deps({ sessions: [ok(gate('moderate')), work, clean] }));
    assert.deepEqual(steps.map((s) => [s.ok, s.result]), [[true, 'not auto-merged: not simple (moderate)']]);
  });

  test('a failed merge call records a failed auto-merge step', async () => {
    const steps = await autoMergeSteps(deps({ sessions: [ok(gate()), work, clean], mergeFails: 'not allowed' }));
    assert.deepEqual(steps.map((s) => [s.ok, s.result]), [[false, 'not auto-merged: the merge call failed']]);
  });

  test('autoMerge off records an auto-merge step that says it is off in the settings', async () => {
    const steps = await autoMergeSteps(deps({ autoMerge: false, sessions: [ok(gate()), work, clean] }));
    assert.deepEqual(steps.map((s) => [s.ok, s.result]), [[true, 'off in the settings']]);
  });

  test('a run whose pull request a violation leaves a draft records an auto-merge step that says draft', async () => {
    const x = deps({ sessions: [ok(gate()), work, ok({ verdict: 'clean', findings: [], test_concerns: ['a test was weakened'] })] });
    const root = tempDir('factory-automerge-step-');
    x.d.ws = { ...x.d.ws, paths: fakeWorkspace({}, root).paths };
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.match(r.detail, /\ndraft: /);
    const steps = readFileSync(join(root, 'logs', 'issue-7', 'steps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      .filter((s) => s.step === 'auto-merge');
    assert.deepEqual(steps.map((s) => [s.ok, s.result]), [[true, 'not auto-merged: draft']]);
    assert.deepEqual(merges(x), []);
  });

  test('a draft with autoMerge off records no auto-merge step', async () => {
    const x = deps({ autoMerge: false, sessions: [ok(gate()), work, ok({ verdict: 'clean', findings: [], test_concerns: ['a test was weakened'] })] });
    const root = tempDir('factory-automerge-step-');
    x.d.ws = { ...x.d.ws, paths: fakeWorkspace({}, root).paths };
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.match(r.detail, /\ndraft: /);
    const file = join(root, 'logs', 'issue-7', 'steps.jsonl');
    const steps = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    assert.deepEqual(steps.filter((s) => s.step === 'auto-merge'), []);
  });

  test('a rework run never auto-merges', async () => {
    const x = deps({ sessions: [work] });
    const r = await runItem(pullRequestItem, 'review', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.calls, []);
  });

  test('a merge run never auto-merges', async () => {
    const x = deps({ sessions: [] });
    const r = await runItem({ ...pullRequestItem, labels: ['agent:merge'] }, 'merge', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.calls, []);
  });

  // Rework and merge runs push changes nobody read yet: auto-merge must be off before they push.
  const pushing = (x, { disableFails = false } = {}) => {
    x.d.gh.disableAutoMerge = async (c, n) => { x.calls.push(['disable', n]); if (disableFails) throw new Error('gh pr merge failed: boom'); };
    x.d.ws.push = async () => { x.calls.push(['push']); };
    return x;
  };
  /** @type {{ stage: string, item: any, sessions: object[] }[]} */
  const pushRuns = [{ stage: 'review', item: pullRequestItem, sessions: [work] }, { stage: 'merge', item: { ...pullRequestItem, labels: ['agent:merge'] }, sessions: [] }];
  for (const { stage, item, sessions } of pushRuns) {
    test(`a ${stage} run turns auto-merge off before it pushes`, async () => {
      const x = pushing(deps({ sessions }));
      const r = await runItem({ ...item, autoMerge: true }, stage, x.d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.deepEqual(x.calls, [['disable', 50], ['push']]);
    });
    test(`a ${stage} run goes on when auto-merge was already off`, async () => {
      const x = pushing(deps({ sessions }));
      const r = await runItem({ ...item, autoMerge: false }, stage, x.d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.deepEqual(x.calls, [['push']]);
    });
    test(`a ${stage} run does not push when auto-merge cannot be turned off`, async () => {
      const x = pushing(deps({ sessions }), { disableFails: true });
      const r = await runItem({ ...item, autoMerge: true }, stage, x.d, 4201);
      assert.equal(r.outcome, 'parked');
      assert.match(r.detail, /boom/);
      assert.deepEqual(x.calls, [['disable', 50]]);
    });
  }
});

// explore and implement resolve a conflict with the base with a merge session, as the merge stage does.
describe('merge session', () => {
  const config = factoryConfig;

  const T = '2026-11-01T10:00:00Z';
  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };

  function fakes({ merge = 'conflict', resolved = true, before = { park: null, flags: [] } } = {}) {
    const d = { events: [], comments: [], sessions: [] };
    d.deps = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => { d.events.push('setup'); return { ok: true, failed: null, output: '' }; },
      runAgent: async (a) => {
        const name = a.prompt.split('\n')[0].replace(/<!-- session: (\w+) -->/, '$1');
        d.sessions.push(name); d.events.push(`session ${name}`);
        return ok({ status: 'complete', summary: 'Merged.', detail: 'Could not decide.' });
      },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {},
        comment: async (c, n, b) => { d.comments.push(b); },
        findPullRequest: async () => null,
        openPullRequest: async () => ({ number: 50, url: 'https://github.com/x/y/pull/50' }),
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: false }),
        mergeBase: async () => { d.events.push('mergeBase'); return merge; },
        abortMerge: async () => { d.events.push('abortMerge'); },
        mergeResolved: async () => { d.events.push('mergeResolved'); return resolved; },
      }),
    };
    return d;
  }

  for (const stage of ['implement', 'explore']) {
    test(`${stage}: a merge session that leaves the merge unresolved parks and runs no other session`, async () => {
      const d = fakes({ resolved: false });
      const r = await runItem({ ...issue, labels: [`agent:${stage}`] }, stage, d.deps, 4201);
      assert.equal(r.outcome, 'parked');
      assert.deepEqual(d.sessions, ['merge']);
      assert.match(d.comments.at(-1), /The merge is still unresolved\. The worktree is left mid-merge\.\n\nCould not decide\./);
    });

    test(`${stage}: the merge session runs after setup, on a fresh merge`, async () => {
      const d = fakes();
      await runItem({ ...issue, labels: [`agent:${stage}`] }, stage, d.deps, 4201);
      const setup = d.events.indexOf('setup');
      assert.ok(setup >= 0, d.events.join(', '));
      assert.equal(d.events[setup + 1], 'mergeBase', d.events.join(', '));
      assert.equal(d.events[setup + 2], 'session merge', d.events.join(', '));
      assert.equal(d.events[setup + 3], 'mergeResolved', d.events.join(', '));
    });

    test(`${stage}: setup does not run on a half-merged tree`, async () => {
      const d = fakes();
      await runItem({ ...issue, labels: [`agent:${stage}`] }, stage, d.deps, 4201);
      const setup = d.events.indexOf('setup');
      assert.ok(d.events.slice(0, setup).lastIndexOf('abortMerge') > d.events.slice(0, setup).lastIndexOf('mergeBase'), d.events.join(', '));
    });

    test(`${stage}: a clean merge with the base runs no merge session`, async () => {
      const d = fakes({ merge: 'clean' });
      await runItem({ ...issue, labels: [`agent:${stage}`] }, stage, d.deps, 4201);
      assert.ok(!d.sessions.includes('merge'), d.sessions.join(', '));
    });
  }

  test('review runs no merge session', async () => {
    const d = fakes();
    const pr = { ...issue, number: 4, kind: 'pr', labels: ['agent:review'], headRef: 'factory/issue-1', headRepo: 'example/web-app' };
    await runItem(pr, 'review', d.deps, 4201);
    assert.ok(!d.sessions.includes('merge'), d.sessions.join(', '));
    assert.ok(!d.events.includes('mergeBase'));
  });
});

// The latest base branch is merged into a reused worktree before explore and implement.
describe('base branch merge', () => {
  const config = factoryConfig;

  const T = '2026-11-01T10:00:00Z';
  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };

  function fakes(merge) {
    const d = { events: [], comments: [] };
    const queue = [
      ok({ confidence: 90, questions: [] }),
      ok({ status: 'complete', summary: 'Changed it.', detail: '' }),
      ok({ verdict: 'clean', findings: [] }),
    ];
    d.deps = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => { d.events.push('setup'); return { ok: true, failed: null, output: '' }; },
      runAgent: async (a) => { d.events.push('agent'); return queue.shift(); },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {},
        comment: async (c, n, b) => { d.comments.push(b); },
        findPullRequest: async () => null,
        openPullRequest: async () => ({ number: 50, url: 'https://github.com/x/y/pull/50' }),
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: false }),
        mergeBase: async (dir) => { d.events.push(`mergeBase ${dir}`); return merge; },
        abortMerge: async (dir) => { d.events.push(`abortMerge ${dir}`); },
        push: async () => { d.events.push('push'); },
      }),
    };
    return d;
  }

  for (const stage of ['implement', 'explore']) {
    test(`${stage}: the base branch is merged in before the first session`, async () => {
      const d = fakes('clean');
      await runItem({ ...issue, labels: [`agent:${stage}`] }, stage, d.deps, 4201);
      const merged = d.events.indexOf(`mergeBase ${inRoot('worktrees', 'issue-1')}`);
      assert.ok(merged >= 0, d.events.join(', '));
      assert.ok(merged < d.events.indexOf('agent'), d.events.join(', '));
    });

    test(`${stage}: a conflict with the base runs a merge session after setup and does not park`, async () => {
      const d = fakes('conflict');
      const queue = stage === 'explore'
        ? [ok({ status: 'complete', summary: 'Merged.', detail: '' }), ok({ writeup: 'Fine.', easy_to_undo: true, small_reach: true })]
        : [ok({ status: 'complete', summary: 'Merged.', detail: '' }), ok({ confidence: 90, questions: [] }),
          ok({ status: 'complete', summary: 'Changed it.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
      const sessions = [];
      d.deps.runAgent = async (a) => { sessions.push(a.prompt.split('\n')[0]); d.events.push('agent'); return queue.shift(); };
      const r = await runItem({ ...issue, labels: [`agent:${stage}`] }, stage, d.deps, 4201);
      assert.notEqual(r.outcome, 'parked', r.detail);
      assert.equal(sessions[0], '<!-- session: merge -->');
      assert.equal(sessions.filter((s) => s === '<!-- session: merge -->').length, 1);
      assert.ok(sessions.length > 1, sessions.join(', '));
      assert.ok(d.events.indexOf('setup') < d.events.indexOf('agent'), d.events.join(', '));
      assert.ok(!d.comments.some((c) => /Merge it by hand/.test(c)));
    });
  }

  test('review does not merge the base branch', async () => {
    const d = fakes('clean');
    const pr = { ...issue, number: 4, kind: 'pr', labels: ['agent:review'], headRef: 'factory/issue-1', headRepo: 'example/web-app' };
    await runItem(pr, 'review', d.deps, 4201);
    assert.ok(!d.events.some((e) => e.startsWith('mergeBase')));
  });
});

describe('owner comments in prompts', () => {
  const T = '2026-11-01T10:00:00Z';
  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails on an empty ledger', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [{ author: 'dennis-brutski', body: 'Keep the empty ledger read-only', at: T }], headRef: null, headRepo: null,
  };

  function deps(agent) {
    const calls = [];
    const queue = [...agent];
    const d = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => { calls.push(a); const r = queue.shift(); if (!r) throw new Error('unexpected agent call'); return r; },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {},
        findPullRequest: async () => null,
        openPullRequest: async () => ({ number: 50, url: 'https://github.com/x/y/pull/50' }),
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        headInfo: async () => ({ sha: `abc${calls.filter((a) => !a.readOnly).length}` }),
        againstBase: async () => fakeView({ messages: async () => ['Fix undo on empty ledger'] }),
      }),
    };
    return { d, calls };
  }

  test("review and fix prompts include the owner's comments", async () => {
    const work = ok({ status: 'complete', summary: 'Changed the undo guard.', detail: '' });
    const { d, calls } = deps([ok({ confidence: 90, questions: [] }), work, ok({ verdict: 'findings', findings: ['x'] }), work, ok({ verdict: 'clean', findings: [] })]);
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done');
    assert.equal(calls.length, 5);
    const [, , reviewCall, fixCall] = calls;
    assert.match(reviewCall.prompt, /### Comments from Dennis\n\n- .*Keep the empty ledger read-only/);
    assert.match(fixCall.prompt, /### Comments from Dennis\n\n- .*Keep the empty ledger read-only/);
  });
});

// An agent that left HEAD detached on top of its branch does not cost the run.
describe('detached HEAD', () => {
  const config = factoryConfig;

  const T = '2026-11-01T10:00:00Z';
  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };

  function deps(branchAfter, attaches) {
    const pushed = [], logs = [], attached = [];
    let onBranch = true;
    const queue = [ok({ confidence: 90, questions: [] }), ok({ status: 'complete', summary: 'Done.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    const d = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: (m) => logs.push(m),
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async () => { const r = queue.shift(); if (!queue.length) onBranch = false; return r; },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {}, findPullRequest: async () => null,
        openPullRequest: async () => ({ number: 50, url: 'https://github.com/x/y/pull/50' }),
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        // As the real one: only a detached HEAD on top of the branch is moved.
        preparePush: async (dir, branch) => {
          if (onBranch) return { sha: 'abc', reattached: false };
          if (branchAfter === null && attaches) { attached.push(branch); return { sha: 'abc', reattached: true }; }
          return { refused: 'not-on-branch', branch: branchAfter };
        },
        push: async (dir, branch, sha) => { pushed.push([branch, sha]); },
      }),
    };
    return { d, pushed, logs, attached };
  }

  test('detached on top of the branch: the branch is moved, then pushed', async () => {
    const { d, pushed, logs, attached } = deps(null, true);
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(attached, ['factory/issue-1']);
    assert.deepEqual(pushed, [['factory/issue-1', 'abc']]);
    assert.ok(logs.some((m) => /#1 HEAD was detached; moved factory\/issue-1 to abc/.test(m)), logs.join('\n'));
  });

  test('detached somewhere else: parks as before, no push', async () => {
    const { d, pushed } = deps(null, false);
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /HEAD is detached/);
    assert.deepEqual(pushed, []);
  });

  test('on another branch: parks as before and does not try to move anything', async () => {
    const { d, pushed, attached } = deps('main', true);
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /HEAD is on `main`/);
    assert.deepEqual([pushed, attached], [[], []]);
  });
});

// A stop for a draft tells the owner to read the flagged changes, not to try again.
describe('draft stops', () => {
  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null,
  };
  const pr = { ...issue, kind: 'pr', headRef: 'factory/issue-7', labels: ['agent:merge'] };

  function deps() {
    const opened = [], comments = [];
    const queue = [ok({ confidence: 87, questions: [] }), ok({ status: 'complete', summary: 'Changed undo.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    let sessions = 0;
    const d = {
      cfg: { ...config, ...scorePad, target: 'web-app', model: 'opus-test', gateModel: 'opus-test' }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => { if (!a.readOnly) sessions++; return queue.shift(); },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async (c, n, body) => { comments.push(body); },
        findPullRequest: async () => null,
        openPullRequest: async (c, a) => { opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: true }),
        headInfo: async () => ({ sha: `abc${sessions}` }),
        againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'test/unit/scoring.test.js' }], messages: async () => ['Fix undo'] }),
        isClean: async () => true, mergeBase: async () => 'clean',
        push: async () => {},
      }),
    };
    return { d, opened, comments };
  }

  function assertDraftStop(body) {
    assert.match(body, /^🏭 \*\*Factory stopped \(/);
    assert.doesNotMatch(body, /touches protected files/);
    assert.doesNotMatch(body, /try again/);
    assert.doesNotMatch(body, /local branch/);
    assert.match(body, /mark it ready/);
    assert.match(body, /`agent:review`/);
    assert.match(body, /test\/unit\/scoring\.test\.js/);
  }

  test('an implement draft stop says to read the changes, not to try again', async () => {
    const { d, comments, opened } = deps();
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done');
    assertDraftStop(comments.at(-1));
    assert.doesNotMatch(opened[0].body, /touches protected files/);
    assert.match(opened[0].body, /^> ⚠ This pull request changes files you should check:/);
  });

  test('a rework draft stop says to read the changes, not to try again', async () => {
    const asked = { ...pr, labels: ['agent:review'], comments: [{ author: 'dennis-brutski', body: 'Rename it.', at: '2026-11-05T10:00:00Z' }] };
    const { d, comments } = deps();
    d.runAgent = async () => ok({ status: 'complete', summary: 'Renamed.', detail: '' });
    let n = 0;
    d.ws.headInfo = async () => ({ sha: `abc${n++}` });
    const r = await runItem(asked, 'review', d, 4201);
    assert.equal(r.outcome, 'done');
    assertDraftStop(comments.at(-1));
  });

  test('a merge draft stop says to read the changes, not to try again', async () => {
    const { d, comments } = deps();
    const r = await runItem(pr, 'merge', d, 4201);
    assert.equal(r.outcome, 'done');
    assertDraftStop(comments.at(-1));
  });

  // On the terminal a draft is a finished run: done, with the pull request's link and why it is a draft.
  // On GitHub it stays a stop: the comment, agent:needs-human, the draft.
  function track(d) {
    const labels = [], drafts = [];
    d.gh.addLabel = async (c, n, l) => { labels.push(l); };
    d.gh.setDraft = async (c, n, v) => { drafts.push(v); };
    return { labels, drafts };
  }

  test('an implement run that opens a draft ends done with the link, and still stops on GitHub', async () => {
    const { d, comments, opened } = deps();
    const { labels } = track(d);
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done');
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50\ndraft: it changes files you should check:\n- .*test\/unit\/scoring\.test\.js$/);
    assert.equal(opened[0].draft, true);
    assertDraftStop(comments.at(-1));
    assert.ok(labels.includes('agent:needs-human'));
    assert.ok(!labels.includes('agent:done'));
  });

  test('a rework that makes a draft ends done with the pull request\'s link, and still stops on GitHub', async () => {
    const asked = { ...pr, url: 'https://github.com/x/y/pull/8', labels: ['agent:review'], comments: [{ author: 'dennis-brutski', body: 'Rename it.', at: '2026-11-05T10:00:00Z' }] };
    const { d, comments } = deps();
    const { labels, drafts } = track(d);
    d.runAgent = async () => ok({ status: 'complete', summary: 'Renamed.', detail: '' });
    let n = 0;
    d.ws.headInfo = async () => ({ sha: `abc${n++}` });
    const r = await runItem(asked, 'review', d, 4201);
    assert.equal(r.outcome, 'done');
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/8\ndraft: it changes files you should check:\n- .*test\/unit\/scoring\.test\.js$/);
    assert.deepEqual(drafts, [true]);
    assertDraftStop(comments.at(-1));
    assert.ok(labels.includes('agent:needs-human'));
  });

  test('a merge that makes a draft ends done with the pull request\'s link, and still stops on GitHub', async () => {
    const { d, comments } = deps();
    const { labels, drafts } = track(d);
    const r = await runItem({ ...pr, url: 'https://github.com/x/y/pull/8' }, 'merge', d, 4201);
    assert.equal(r.outcome, 'done');
    assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/8\ndraft: it changes files you should check:\n- .*test\/unit\/scoring\.test\.js$/);
    assert.deepEqual(drafts, [true]);
    assertDraftStop(comments.at(-1));
    assert.ok(labels.includes('agent:needs-human'));
  });
});

// The gate can run on its own, cheaper model; every other session keeps cfg.model.
describe('gate model', () => {
  const config = factoryConfig;

  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null,
  };

  function deps(models) {
    const opened = [], seen = [];
    const queue = [ok({ confidence: 87, questions: [] }), ok({ status: 'complete', summary: 'Changed undo.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    let sessions = 0;
    const d = {
      cfg: { ...config, ...scorePad, target: 'web-app', ...models }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => { seen.push(a.cfg.model); if (!a.readOnly) sessions++; return queue.shift(); },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {},
        findPullRequest: async () => null,
        openPullRequest: async (c, a) => { opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: true }),
        headInfo: async () => ({ sha: `abc${sessions}` }),
        againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'src/state.js' }], messages: async () => ['Fix undo'] }),
        isClean: async () => true, mergeBase: async () => 'clean',
        push: async () => {},
      }),
    };
    return { d, opened, seen };
  }

  const run = async (models) => {
    const x = deps(models);
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    return { ...x, last: x.opened[0].body.trimEnd().split('\n').at(-1) };
  };

  test('the gate runs on gateModel, implement and review on model', async () => {
    const { seen, d } = await run({ model: 'opus', gateModel: 'sonnet' });
    assert.deepEqual(seen, ['sonnet', 'opus', 'opus']); // gate, implement, review
    assert.equal(d.cfg.model, 'opus'); // the shared settings are not changed
  });

  test('without gateModel the gate runs on model', async () => {
    for (const gateModel of [undefined, null]) {
      const { seen } = await run({ model: 'opus', gateModel });
      assert.deepEqual(seen, ['opus', 'opus', 'opus']);
    }
  });

  test('the provenance line names the gate model, and model when there is no gateModel', async () => {
    assert.match((await run({ model: 'opus', gateModel: 'sonnet' })).last, / · gate sonnet · implement opus · review opus · gate confidence 87 · /);
    for (const gateModel of ['opus', undefined, null])
      assert.match((await run({ model: 'opus', gateModel })).last, / · gate opus · implement opus · review opus · gate confidence 87 · /);
  });
});

// A cheaper model may write the first draft of a simple issue; review and fix stay on cfg.model.
describe('implement model', () => {
  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null,
  };
  const simpleGate = { confidence: 90, questions: [], difficulty: 'simple', files: ['src/a.js'] };

  function deps(gate, models, review = { verdict: 'clean', findings: [] }) {
    const opened = [], seen = [];
    const queue = [ok(gate), ok({ status: 'complete', summary: 'Changed undo.', detail: '' }), ok(review),
      ok({ status: 'complete', summary: 'Fixed.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    let sessions = 0;
    const d = {
      cfg: { ...config, ...scorePad, target: 'web-app', ...models }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => {
        seen.push({ session: a.prompt.match(/<!-- session: (\w+) -->/)[1], model: a.cfg.model });
        if (!a.readOnly) sessions++;
        return queue.shift();
      },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {},
        findPullRequest: async () => null,
        openPullRequest: async (c, a) => { opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: true }),
        headInfo: async () => ({ sha: `abc${sessions}` }),
        againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'src/state.js' }], messages: async () => ['Fix undo'] }),
        isClean: async () => true, mergeBase: async () => 'clean',
        push: async () => {},
      }),
    };
    return { d, opened, seen };
  }

  const run = async (gate, models, review) => {
    const x = deps(gate, models, review);
    const r = await runItem(issue, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    return { ...x, last: x.opened[0].body.trimEnd().split('\n').at(-1) };
  };

  test('the gate reports difficulty and the likely files', () => {
    const { properties, required } = schemas.gate;
    assert.deepEqual(properties.difficulty.enum, ['simple', 'normal', 'hard']);
    assert.equal(properties.files.type, 'array');
    assert.ok(required.includes('difficulty') && required.includes('files'));
    assert.ok(required.includes('confidence') && required.includes('questions'));
  });

  test('the gate reports contradictions and missing files as lists', () => {
    const { properties, required } = schemas.gate;
    assert.deepEqual(properties.contradictions, { type: 'array', items: { type: 'string' } });
    assert.deepEqual(properties.missing, { type: 'array', items: { type: 'string' } });
    assert.ok(required.includes('contradictions') && required.includes('missing'));
  });

  test('the gate checks the issue\'s claims, each with a verdict and evidence', () => {
    const { properties, required } = schemas.gate;
    assert.deepEqual(properties.claims, { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['claim', 'verdict', 'evidence'],
      properties: { claim: { type: 'string' }, verdict: { type: 'string', enum: ['holds', 'wrong', 'unclear'] }, evidence: { type: 'string' } },
    } });
    assert.ok(required.includes('claims'));
  });

  test('the gate scores clarity, size and checkable, each 1 to 3', () => {
    const { properties, required } = schemas.gate;
    const score = { type: 'integer', minimum: 1, maximum: 3 };
    assert.deepEqual(properties.scores.properties, { clarity: score, size: score, checkable: score });
    assert.deepEqual(properties.scores.required, ['clarity', 'size', 'checkable']);
    assert.ok(required.includes('scores'));
  });

  test('a simple issue is drafted on simpleModel, reviewed and fixed on model', async () => {
    const { seen } = await run(simpleGate, { model: 'opus', gateModel: 'sonnet', simpleModel: 'sonnet' },
      { verdict: 'findings', findings: ['Missing test for redo'] });
    assert.deepEqual(seen, [
      { session: 'gate', model: 'sonnet' }, { session: 'implement', model: 'sonnet' },
      { session: 'review', model: 'opus' }, { session: 'fix', model: 'opus' }, { session: 'review', model: 'opus' },
    ]);
  });

  test('a normal issue is drafted on model', async () => {
    const { seen } = await run({ ...simpleGate, difficulty: 'normal' }, { model: 'opus', gateModel: 'sonnet', simpleModel: 'sonnet' });
    assert.deepEqual(seen.map((s) => s.model), ['sonnet', 'opus', 'opus']);
  });

  test('a re-run after a stop is drafted on model', async () => {
    const x = deps(simpleGate, { model: 'opus', gateModel: 'sonnet', simpleModel: 'sonnet' });
    const again = { ...issue, comments: [{ author: 'dennis-brutski', at: '2026-11-01T11:00:00Z',
      body: stopped('implement', 'The implement step failed: timeout', 'agent:needs-human') }] };
    const r = await runItem(again, 'implement', x.d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(x.seen.map((s) => s.model), ['sonnet', 'opus', 'opus']);
  });

  test('the provenance line names the implement model, and the difficulty only when it differs from model', async () => {
    assert.match((await run(simpleGate, { model: 'opus', gateModel: 'sonnet', simpleModel: 'sonnet' })).last,
      / · gate sonnet · implement sonnet \(simple\) · review opus · gate confidence 90 · /);
    assert.match((await run({ ...simpleGate, difficulty: 'hard' }, { model: 'opus', gateModel: 'sonnet', simpleModel: 'sonnet' })).last,
      / · gate sonnet · implement opus · review opus · gate confidence 90 · /);
    assert.match((await run(simpleGate, { model: 'opus', gateModel: 'opus', simpleModel: null })).last,
      / · gate opus · implement opus · review opus · gate confidence 90 · /);
  });
});

// Sandbox leftovers from this run's sessions are cleared before the factory looks at the worktree and runs the checks.
describe('leftovers', () => {
  const config = factoryConfig;

  const T = '2026-11-01T10:00:00Z';
  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };

  test('leftovers are removed before the clean check and the checks', async () => {
    const order = [];
    const queue = [ok({ confidence: 90, questions: [] }), ok({ status: 'complete', summary: 'Done.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    let sessionsDone = false;
    const d = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async () => { const r = queue.shift(); if (!queue.length) sessionsDone = true; return r; },
      runChecks: async () => { order.push('checks'); return { ok: true, failed: null, output: '' }; },
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {}, findPullRequest: async () => null,
        openPullRequest: async () => ({ number: 50, url: 'https://github.com/x/y/pull/50' }),
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        isClean: async () => { if (sessionsDone) order.push('clean?'); return true; }, // the review's read-only check
        preparePush: async () => { if (sessionsDone) order.push('leftovers, clean?'); return { sha: 'abc', reattached: false }; },
      }),
    };
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.deepEqual(order.slice(-2), ['leftovers, clean?', 'checks']); // leftovers before the clean check: test/workspace.test.mjs
  });
});

describe('provenance', () => {
  const config = factoryConfig;

  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null,
  };

  function deps(extra = {}) {
    const opened = [];
    const queue = [ok({ confidence: 87, questions: [] }), ok({ status: 'complete', summary: 'Changed undo.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    let sessions = 0;
    const d = {
      cfg: { ...config, ...scorePad, target: 'web-app', model: 'opus-test', gateModel: 'opus-test' }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => { if (!a.readOnly) sessions++; return queue.shift(); },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {},
        findPullRequest: async () => null,
        openPullRequest: async (c, a) => { opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: true }),
        headInfo: async () => ({ sha: `abc${sessions}` }),
        againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'src/state.js' }], messages: async () => ['Fix undo'] }),
        isClean: async () => true, mergeBase: async () => 'clean',
        push: async () => {},
      }),
      ...extra,
    };
    return { d, opened };
  }

  test('the pull request body ends with how it was built', async () => {
    const { d, opened } = deps({ factoryCommit: 'f00ba12' });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    const body = opened[0].body;
    const last = body.trimEnd().split('\n').at(-1);
    assert.equal(last, '🏭 Built by issue-to-pr-factory f00ba12 · gate opus-test · implement opus-test · review opus-test · gate confidence 87 · session logs: runs/web-app/logs/issue-7/');
    assert.match(body, /\n---\n🏭 Built by/);
    assert.match(body, /Closes #7/);
  });

  test('a target without checks says (none) in the checks section', async () => {
    const { d, opened } = deps();
    d.cfg = { ...d.cfg, checks: [] };
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done', r.detail);
    assert.match(opened[0].body, /no network\): \(none\) — all passed\./);
  });

  test('an unknown factory commit says unknown', async () => {
    const { d, opened } = deps();
    await runItem(issue, 'implement', d, 4201);
    assert.match(opened[0].body, /🏭 Built by issue-to-pr-factory unknown · gate opus-test · implement opus-test · review opus-test · gate confidence 87 ·/);
  });
});

describe('park and pull request text', () => {
  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null,
  };
  const OUTPUT = 'not ok 1 - undo\n  ```\n  expected 2\nnot ok 2 - redo';

  /** @param {{ gate?: { confidence: number, questions: (string | { question: string, options: string[], recommended: number | null })[], contradictions?: string[], missing?: string[], scores?: { clarity: number, size: number, checkable: number } }, changes?: { status: string, path: string }[], runSetup?: () => Promise<object>, runChecks?: () => Promise<object>, factoryCommit?: string }} [opts] */
  function deps({ gate = { confidence: 87, questions: [] }, changes = [{ status: 'M', path: 'src/state.js' }], ...extra } = {}) {
    const opened = [], comments = [];
    const queue = [ok(gate), ok({ status: 'complete', summary: 'Changed undo.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    let sessions = 0;
    const d = {
      cfg: { ...config, ...scorePad, target: 'web-app', model: 'opus-test', gateModel: 'opus-test' }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => { if (!a.readOnly) sessions++; return queue.shift(); },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async (c, n, body) => { comments.push(body); },
        findPullRequest: async () => null,
        openPullRequest: async (c, a) => { opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: true }),
        headInfo: async () => ({ sha: `abc${sessions}` }),
        againstBase: async () => fakeView({ changes: async () => changes, messages: async () => ['Fix undo'] }),
        isClean: async () => true, mergeBase: async () => 'clean',
        push: async () => {},
      }),
      ...extra,
    };
    return { d, opened, comments };
  }
  const BAD = 'Fixes #3 @someone ![](https://e.example/x)';
  const UNSAFE = /Fixes #3|@someone|!\[\]/;

  test('the gate\'s questions, contradictions and missing files are made safe before they are posted', async () => {
    const { d, comments } = deps({ gate: { confidence: 90, questions: [BAD], contradictions: [BAD], missing: [BAD] } });
    await runItem(issue, 'implement', d, 4201);
    assert.match(comments.at(-1), /Contradictions:/);
    assert.doesNotMatch(comments.at(-1), UNSAFE);
  });

  test('test concerns, findings after the fix and test changes are made safe in the pull request body', async () => {
    const queue = [ok({ confidence: 87, questions: [] }), ok({ status: 'complete', summary: 'Changed undo.', detail: '', test_changes: [{ file: 'test/a.test.js', test: BAD, reason: BAD }] }),
      ok({ verdict: 'findings', findings: ['x'], test_concerns: [BAD] }), ok({ status: 'complete', summary: 'Fixed.', detail: '' }),
      ok({ verdict: 'findings', findings: [BAD] })];
    const { d, opened, comments } = deps();
    d.runAgent = async () => queue.shift();
    await runItem(issue, 'implement', d, 4201);
    const body = opened[0].body;
    assert.match(body, /## Review findings after the fix/);
    assert.match(body, /## Tests changed/);
    assert.match(body, /test concern from the review/);
    assert.doesNotMatch(body, UNSAFE);
    assert.doesNotMatch(comments.at(-1), UNSAFE);
  });

  test('a failed step\'s reason is made safe before it is posted', async () => {
    const { d, comments } = deps();
    d.runAgent = async () => ({ ok: false, output: null, reason: BAD, sessionId: '' });
    await runItem(issue, 'implement', d, 4201);
    assert.match(comments.at(-1), /step failed/);
    assert.doesNotMatch(comments.at(-1), UNSAFE);
  });

  const folded = (output, n) => `<details><summary>Output (${n})</summary>\n\n\`\`\`\n${output.replaceAll('```', "'''")}\n\`\`\`\n\n</details>`;
  const asComment = (body) => ({ author: 'dennis-brutski', body, at: '2026-11-02T10:00:00Z' });

  test('a failing check parks with its first sentence and the full output folded away', async () => {
    const { d, comments } = deps({ runChecks: async () => ({ ok: false, failed: 'npm test', output: OUTPUT }) });
    const answers = [ok({ confidence: 87, questions: [] }), ok({ status: 'complete', summary: 'Changed undo.', detail: '' }), ok({ verdict: 'clean', findings: [] }), ok({ status: 'complete', summary: 'Fixed.', detail: '' })];
    d.runAgent = async () => answers.shift(); // the fix commits nothing: the checks run again, without a review
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'parked');
    assert.equal(r.detail, `\`npm test\` failed when the factory ran the checks:\n\n${folded(OUTPUT, '4 lines')}`);
    assert.equal(stopLabel(comments.at(-1)), 'a check failed');
    assert.ok(lastStopReason({ comments: [asComment(comments.at(-1))] }, d.cfg).includes(OUTPUT.replaceAll('```', "'''")));
  });

  test('a failing setup parks with its first sentence and one line of output folded away', async () => {
    const { d, comments } = deps({ runSetup: async () => ({ ok: false, failed: 'npm ci', output: 'npm ERR! missing lock' }) });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.detail, `\`npm ci\` failed in the worktree (setup):\n\n${folded('npm ERR! missing lock', '1 line')}`);
    assert.equal(stopLabel(comments.at(-1)), 'setup failed');
    assert.ok(lastStopReason({ comments: [asComment(comments.at(-1))] }, d.cfg).includes('npm ERR! missing lock'));
  });

  test('a failing setup through the proxy names the hosts the proxy refused', async () => {
    const { d, comments } = deps({ runSetup: async () => ({ ok: false, failed: 'npm ci', output: 'E403', refused: [{ host: 'x.com', why: 'unlisted' }], requests: 1 }) });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.detail, `\`npm ci\` failed in the worktree (setup):\n\nsetup tried to reach \`x.com\`, which is not in \`setupHosts\`.\n\n${folded('E403', '1 line')}`);
    assert.equal(stopLabel(comments.at(-1)), 'setup failed');
  });

  test('a trailing newline in the output does not count as another line', async () => {
    const { d } = deps({ runSetup: async () => ({ ok: false, failed: 'npm ci', output: 'npm ERR! missing lock\n' }) });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.match(r.detail, /<summary>Output \(1 line\)<\/summary>/);
    assert.ok(r.detail.includes('npm ERR! missing lock'));
  });

  test('the pull request body has headings, one tick per check, and the footer last', async () => {
    const { d, opened } = deps({ factoryCommit: 'f00ba12' });
    await runItem(issue, 'implement', d, 4201);
    const body = opened[0].body;
    assert.match(body, /^Closes #7\n\n## What changed\n\nChanged undo\.\n\n## Checks\n\n✅ `npm test`\n✅ `npm run e2e`\n/);
    assert.match(body, /\n---\n🏭 Built by issue-to-pr-factory f00ba12 · [^\n]+$/);
  });

  test('park reasons leave an empty line before each list', async () => {
    const unclear = deps({ gate: { confidence: 20, questions: ['Which?'] } });
    const r1 = await runItem(issue, 'implement', unclear.d, 4201);
    assert.match(r1.detail, /Questions:\n\n- Which\?/);

    const touched = deps({ changes: [{ status: 'M', path: 'test/unit/scoring.test.js' }] });
    await runItem(issue, 'implement', touched.d, 4201);
    assert.match(touched.comments.at(-1), /is a draft because it changes files you should check:\n\n- /);
  });

  test('a contradiction stops the run whatever the confidence, and the stop lists it', async () => {
    const { d, comments, opened } = deps({ gate: { confidence: 90, questions: ['Which one?'], contradictions: ['Item 2 says A, item 4 says not A'], missing: [] } });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'parked');
    assert.equal(r.detail, [
      `This issue is not clear enough to build without guessing (confidence 90 of 100, needs ${d.cfg.confidenceThreshold}).`,
      'Contradictions:\n\n- Item 2 says A, item 4 says not A',
      'Questions:\n\n- Which one?',
      'Answer in a comment, then remove the label.',
    ].join('\n\n'));
    assert.equal(stopLabel(comments.at(-1)), 'not clear enough');
    assert.equal(opened.length, 0);
  });

  test('the gate\'s stop lists missing files after the questions', async () => {
    const { d } = deps({ gate: { confidence: 20, questions: ['Which?'], contradictions: [], missing: ['lib/undo.mjs'] } });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.detail, [
      `This issue is not clear enough to build without guessing (confidence 20 of 100, needs ${d.cfg.confidenceThreshold}).`,
      'Questions:\n\n- Which?',
      'Missing:\n\n- lib/undo.mjs',
      'Answer in a comment, then remove the label.',
    ].join('\n\n'));
  });

  const BLANK = { question: 'Should the limit count blank lines?', options: ['No, only code lines', 'Yes, every line'], recommended: 0 };

  test('the gate\'s stop numbers questions with options and asks for an answer like 1a', async () => {
    const { d, comments } = deps({ gate: { confidence: 20, questions: [BLANK], contradictions: [], missing: [] } });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.detail, [
      `This issue is not clear enough to build without guessing (confidence 20 of 100, needs ${d.cfg.confidenceThreshold}).`,
      'Questions:\n\n1. Should the limit count blank lines?\n   a. No, only code lines (recommended)\n   b. Yes, every line',
      'Answer in a comment, for example `1a`, then remove the label.',
    ].join('\n\n'));
    assert.equal(stopLabel(comments.at(-1)), 'not clear enough');
  });

  test('a reply like 1a reaches every session as the question and the chosen option', async () => {
    const first = deps({ gate: { confidence: 20, questions: [BLANK] } });
    await runItem(issue, 'implement', first.d, 4201);
    const answered = { ...issue, comments: [
      { author: 'dennis-brutski', body: stopped('implement', first.comments.at(-1).split('\n\n').slice(1, -1).join('\n\n'), 'agent:needs-human'), at: T },
      { author: 'dennis-brutski', body: '1a, please', at: T2 },
    ] };
    const { d } = deps();
    const prompts = [], run = d.runAgent;
    d.runAgent = async (a) => { prompts.push(a); return run(a); };
    await runItem(answered, 'implement', d, 4201);
    assert.equal(prompts.length, 3);
    for (const a of prompts) assert.match(a.prompt, /^- Should the limit count blank lines\? No, only code lines, please$/m);
    assert.doesNotMatch(prompts[0].prompt, /Factory stopped/);
  });

  test('each reply like 1a is read against the newest not-clear stop before it', async () => {
    const NAME = { question: 'What is the flag called?', options: ['--max', '--limit'], recommended: 0 };
    const stopFor = async (q) => {
      const s = deps({ gate: { confidence: 20, questions: [q] } });
      await runItem(issue, 'implement', s.d, 4201);
      return stopped('implement', s.comments.at(-1).split('\n\n').slice(1, -1).join('\n\n'), 'agent:needs-human');
    };
    const answered = { ...issue, comments: [
      { author: 'dennis-brutski', body: await stopFor(BLANK), at: '2026-11-01T10:00:00Z' },
      { author: 'dennis-brutski', body: '1a', at: '2026-11-01T11:00:00Z' },
      { author: 'dennis-brutski', body: await stopFor(NAME), at: '2026-11-01T12:00:00Z' },
      { author: 'dennis-brutski', body: '1b', at: '2026-11-01T13:00:00Z' },
    ] };
    const { d } = deps();
    const prompts = [], run = d.runAgent;
    d.runAgent = async (a) => { prompts.push(a); return run(a); };
    await runItem(answered, 'implement', d, 4201);
    assert.match(prompts[0].prompt, /^- Should the limit count blank lines\? No, only code lines$/m);
    assert.match(prompts[0].prompt, /^- What is the flag called\? --limit$/m);
  });

  test('missing entries alone do not stop a run, and later stops do not list them', async () => {
    const clear = deps({ gate: { confidence: 90, questions: [], contradictions: [], missing: ['lib/undo.mjs'] } });
    assert.equal((await runItem(issue, 'implement', clear.d, 4201)).outcome, 'done');
    const failing = deps({ gate: { confidence: 90, questions: [], contradictions: [], missing: ['lib/undo.mjs'] },
      runChecks: async () => ({ ok: false, failed: 'npm test', output: 'not ok' }) });
    const r = await runItem(issue, 'implement', failing.d, 4201);
    assert.equal(r.outcome, 'parked');
    assert.doesNotMatch(r.detail, /Missing|lib\/undo\.mjs/);
  });

  test('a gate answer without contradictions or missing stops only on low confidence', async () => {
    assert.equal((await runItem(issue, 'implement', deps({ gate: { confidence: 87, questions: [] } }).d, 4201)).outcome, 'done');
    const r = await runItem(issue, 'implement', deps({ gate: { confidence: 20, questions: ['Which?'] } }).d, 4201);
    assert.equal(r.detail, `This issue is not clear enough to build without guessing (confidence 20 of 100, needs ${deps().d.cfg.confidenceThreshold}).`
      + '\n\nQuestions:\n\n- Which?\n\nAnswer in a comment, then remove the label.');
  });

  test('a score of 1 stops the run even at confidence 95, and the stop shows the three scores', async () => {
    const { d, comments, opened } = deps({ gate: { confidence: 95, questions: ['How is it checked?'], contradictions: [], missing: [], scores: { clarity: 3, size: 2, checkable: 1 } } });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'parked');
    assert.equal(r.detail, [
      `This issue is not clear enough to build without guessing (confidence 95 of 100, needs ${d.cfg.confidenceThreshold}; clarity 3 · size 2 · checkable 1).`,
      'Questions:\n\n- How is it checked?',
      'Answer in a comment, then remove the label.',
    ].join('\n\n'));
    assert.equal(stopLabel(comments.at(-1)), 'not clear enough');
    assert.equal(opened.length, 0);
  });

  test('scores of 2 and 3 do not stop a confident run', async () => {
    const { d } = deps({ gate: { confidence: 90, questions: [], contradictions: [], missing: [], scores: { clarity: 2, size: 3, checkable: 2 } } });
    assert.equal((await runItem(issue, 'implement', d, 4201)).outcome, 'done');
  });

  test('a low confidence stop shows the scores too', async () => {
    const { d } = deps({ gate: { confidence: 55, questions: ['Which?'], contradictions: [], missing: [], scores: { clarity: 2, size: 3, checkable: 2 } } });
    const r = await runItem(issue, 'implement', d, 4201);
    assert.match(r.detail, new RegExp(`^This issue is not clear enough to build without guessing \\(confidence 55 of 100, needs ${d.cfg.confidenceThreshold}; clarity 2 · size 3 · checkable 2\\)\\.`));
  });

  test('rework and merge parks leave an empty line before the list of protected files', async () => {
    const pr = { ...issue, kind: 'pr', headRef: 'factory/issue-7', labels: ['agent:merge'] };
    const merged = deps({ changes: [{ status: 'M', path: 'test/unit/scoring.test.js' }] });
    await runItem(pr, 'merge', merged.d, 4201);
    assert.match(merged.comments.at(-1), /so the pull request is now a draft:\n\n- /);

    const asked = { ...pr, labels: ['agent:review'], comments: [{ author: 'dennis-brutski', body: 'Rename it.', at: '2026-11-05T10:00:00Z' }] };
    const reworked = deps({ changes: [{ status: 'M', path: 'test/unit/scoring.test.js' }] });
    reworked.d.runAgent = async () => ok({ status: 'complete', summary: 'Renamed.', detail: '' });
    let n = 0;
    reworked.d.ws.headInfo = async () => ({ sha: `abc${n++}` });
    await runItem(asked, 'review', reworked.d, 4201);
    assert.match(reworked.comments.at(-1), /it changes files you should check, so the pull request is now a draft:\n\n- /);
  });
});

describe('skipped tests', () => {
  const config = factoryConfig;

  const T = '2026-11-01T10:00:00Z';
  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };

  function deps(testDiff) {
    const opened = [], diffs = [];
    const queue = [ok({ confidence: 90, questions: [] }), ok({ status: 'complete', summary: 'Done.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    const d = {
      cfg: { ...config, ...scorePad }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async () => queue.shift() ?? (() => { throw new Error('unexpected agent call'); })(),
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {}, findPullRequest: async () => null,
        openPullRequest: async (cfg, pr) => { opened.push(pr); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        againstBase: async () => fakeView({
          changes: async () => [{ status: 'A', path: 'test/undo.test.js' }],
          diff: async (pathspec) => { diffs.push(pathspec); return testDiff; },
        }),
      }),
    };
    return { d, opened, diffs };
  }

  test('a skipped test in the test folders makes the pull request a draft', async () => {
    const { d, opened, diffs } = deps("+++ b/test/undo.test.js\n+test.skip('undo', () => {})");
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(opened[0].draft, true);
    assert.match(opened[0].body, /test skipped or singled out/);
    assert.match(r.detail, /test skipped or singled out/);
    assert.deepEqual(diffs.at(-1), scorePad.testDirs);
  });

  test('a skipped-test line and a file path arrive harmless in the stop comment and the pull request body', async () => {
    const evil = '@mallory ![x](https://e.x/p.png) Fixes #9';
    const { d, opened } = deps(`+++ b/test/undo.test.js\n+test.skip('${evil}', () => {})`);
    const comments = [];
    /** @type {any} */ (d.gh).comment = async (c, n, b) => { comments.push(b); };
    // One changed test only gains lines (a note), the other loses one (a flag).
    d.ws.againstBase = async () => fakeView({
      changes: async () => [{ status: 'M', path: `test/${evil}.test.js` }, { status: 'M', path: `e2e/${evil}.test.js` }],
      diff: async (pathspec) => (String(pathspec).startsWith('e2e/') ? '@@ -1 +1 @@\n-a\n+b'
        : `+++ b/test/undo.test.js\n@@ -1 +1,2 @@\n+test.skip('${evil}', () => {})`),
    });
    await runItem(issue, 'implement', d, 4201);
    const stop = comments.find((c) => c.includes('test skipped or singled out'));
    for (const text of [stop, opened[0].body]) {
      assert.match(text, /test skipped or singled out/);
      assert.match(text, /existing test changed \(M\): e2e\//);
      assert.doesNotMatch(text, /@mallory|!\[x\]|Fixes #9/);
    }
    assert.match(opened[0].body, /test cases added: test\//);
  });

  test('new tests without skips open a ready pull request', async () => {
    const { d, opened } = deps("+++ b/test/undo.test.js\n+test('undo', () => {})");
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'done');
    assert.equal(opened[0].draft, false);
  });
});

// The existing tests a session changed: in the work answer, the prompts and the pull request body.
const vars = { number: 7, branch: 'factory/issue-7', base: 'main', title: 'T', body: 'B', comments: 'C', findings: 'F', since: null };

test('the work answer asks for the changed tests', () => {
  assert.ok(schemas.work.required.includes('test_changes'));
  assert.deepEqual(schemas.work.properties.test_changes.items.required, ['file', 'test', 'reason']);
});

for (const name of ['implement', 'fix', 'rework']) {
  test(`the ${name} prompt asks for each changed or deleted test`, () => {
    assert.match(renderPrompt(name, vars, {}), /`test_changes`: one entry per existing test you changed or deleted/);
  });
}

// How test changes are added to the pull request body, and how its "## Tests that change" list is read
// back from the factory's own part only: test/pr-body.test.mjs.
test('an issue is read in full', () => {
  assert.deepEqual(testsThatChange('x\n\n## Tests that change\n\n- `test/a.test.js`\n'), ['test/a.test.js']);
});

// The factory reads which test files an issue says will change, from its "## Tests that change" section.
test('a section with two bullets gives both paths', () => {
  const body = '## Tests that change\n\n- `test/a.test.js`: now expects 2\n- `test/b.test.js` goes, its logic is removed\n';
  assert.deepEqual(testsThatChange(body), ['test/a.test.js', 'test/b.test.js']);
});

test('text outside the section is ignored', () => {
  const body = [
    '## Problem', '', '- `src/x.js` is wrong', '',
    '## Tests that change', '', '- `test/a.test.js`: and `test/c.test.js` is mentioned here', '',
    '## Out of scope', '', '- `test/b.test.js`', '',
  ].join('\n');
  assert.deepEqual(testsThatChange(body), ['test/a.test.js']);
});

// The issue lists the protected files a run may change under "## Protected files that change". A pull request gives none:
// a branch with protected changes parks before setup on every later run, so only the first implement run reads the list.
test('the protected files an issue lists are read from their own section', () => {
  const body = '## Tests that change\n\n- `test/a.test.js`\n\n## Protected files that change\n\n- `config.mjs`: a turns key\n- `lib/agent.mjs`\n';
  assert.deepEqual(protectedThatChangeOf({ kind: 'issue', number: 7, body }), ['config.mjs', 'lib/agent.mjs']);
  assert.deepEqual(testsThatChange(body), ['test/a.test.js']);
  assert.deepEqual(protectedThatChangeOf({ kind: 'pr', number: 12, headRef: 'factory/issue-7', body: `Closes #7\n\n${body}\n## What changed\n` }), []);
  assert.deepEqual(protectedThatChangeOf({ kind: 'issue', number: 7, body: '## Problem\n\n- `config.mjs`\n' }), []);
});

test('no section gives an empty list', () => {
  assert.deepEqual(testsThatChange('## Problem\n\n- `test/a.test.js`\n'), []);
  assert.deepEqual(testsThatChange(''), []);
  assert.deepEqual(testsThatChange(undefined), []);
});

test('a section without bullets gives an empty list', () => {
  assert.deepEqual(testsThatChange('## Tests that change\n\nNone, `test/a.test.js` stays.\n'), []);
});

describe('session usage', () => {
  const config = factoryConfig;

  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null,
  };
  const result = (output, turns, cost, extra = {}) => JSON.stringify({
    type: 'result', is_error: false, structured_output: output, num_turns: turns, duration_ms: 252_000, total_cost_usd: cost,
    usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 900, output_tokens: 18_000 },
    permission_denials: [], ...extra,
  });

  function setup(sessions) {
    const root = tempDir('stages-usage-');
    const logs = [], opened = [];
    /** @type {Deps} */
    const d = {
      cfg: { ...config, ...scorePad, target: 'web-app', model: 'opus-test' }, root, log: (m) => logs.push(m),
      factoryCommit: 'f00ba12',
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => {
        const s = sessions.shift();
        if (s.stdout !== undefined) { mkdirSync(join(a.logFile, '..'), { recursive: true }); writeFileSync(a.logFile, `${s.stdout}\n--- stderr ---\n\n`); }
        return s.r;
      },
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {},
        findPullRequest: async () => null,
        openPullRequest: async (c, a) => { opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({}, root),
    };
    return { d, logs, opened, root };
  }

  test('each session logs what it used, and the pull request has the totals of every run', async () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    const { d, logs, opened, root } = setup([
      { stdout: result(gate, 2, 0.1), r: ok(gate) },
      { stdout: result(work, 20, 0.7, { permission_denials: [{}, {}] }), r: ok(work) },
      { stdout: JSON.stringify({ type: 'result', structured_output: review }), r: ok(review) }, // no usage, as the fake claude
    ]);
    try {
      const logDir = d.ws.paths(7).logs;
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, '1-1-implement.json'), `${result(work, 10, 0.25)}\n--- stderr ---\n\n`); // an earlier run
      writeFileSync(join(logDir, '1-2-implement.json'), 'killed\n--- stderr ---\ntimed out\n'); // a crashed one
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.ok(logs.includes('#7 gate session ended · 2 turns · 4m12s · 1k in (90% cached) · 18k out · ≈ $0.10'), logs.join('\n'));
      assert.ok(logs.includes('#7 implement session ended · 20 turns · 4m12s · 1k in (90% cached) · 18k out · ≈ $0.70 · 2 denied'), logs.join('\n'));
      assert.ok(logs.includes('#7 review session ended'), logs.join('\n'));
      const last = opened[0].body.trimEnd().split('\n').at(-1);
      assert.match(last, / · gate confidence 87 · agent use so far: 5 sessions · 32 turns · ≈ \$1\.05 · session logs: runs\/web-app\/logs\/issue-7\/$/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a session killed before its result still logs how many tool calls were refused', async () => {
    const event = (id) => JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: 'Read', tool_use_id: id, message: 'No.' });
    for (const localRun of [false, true]) {
      const { d, logs, root } = setup([{ stdout: `${event('a')}\n${event('b')}`, r: { ok: false, output: null, reason: 'timed out', sessionId: 's' } }]);
      try {
        await runItem(issue, 'implement', { ...d, cfg: { ...d.cfg, localRun } }, 4201);
        assert.ok(logs.includes('#7 gate session ended · 2 denied'), logs.join('\n'));
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  test('one session so far is named in the singular', async () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    const { d, opened, root } = setup([{ stdout: result(gate, 2, 0.1), r: ok(gate) }, { r: ok(work) }, { r: ok(review) }]);
    try {
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      const last = opened[0].body.trimEnd().split('\n').at(-1);
      assert.match(last, / · agent use so far: 1 session · 2 turns · ≈ \$0\.10 · session logs: /);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a failed session still logs what it used before parking', async () => {
    const { d, logs, root } = setup([{ stdout: result(null, 3, 0.05), r: { ok: false, output: null, reason: 'it hit the turn limit', sessionId: 's' } }]);
    try {
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'parked');
      const i = logs.findIndex((m) => m.startsWith('#7 gate session ended · 3 turns'));
      assert.ok(i >= 0, logs.join('\n'));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a missing log file adds no line and does not park', async () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    const { d, logs, opened, root } = setup([{ r: ok(gate) }, { r: ok(work) }, { r: ok(review) }]);
    try {
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.ok(!logs.some((m) => m.includes('session ended')), logs.join('\n'));
      assert.doesNotMatch(opened[0].body, /agent use so far/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a log folder with no readable log adds no agent use', async () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    const { d, opened, root } = setup([{ r: ok(gate) }, { r: ok(work) }, { r: ok(review) }]);
    try {
      mkdirSync(join(d.ws.paths(7).logs, 'odd.json'), { recursive: true }); // named like a log, but a folder
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.doesNotMatch(opened[0].body, /agent use so far/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a .json file that is not a session log does not count in the agent use', async () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    const { d, opened, root } = setup([{ stdout: result(gate, 2, 0.1), r: ok(gate) }, { r: ok(work) }, { r: ok(review) }]);
    try {
      const logDir = d.ws.paths(7).logs;
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, 'checks-smoke.json'), `${result(work, 10, 0.25)}\n--- stderr ---\n\n`);
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      const last = opened[0].body.trimEnd().split('\n').at(-1);
      assert.match(last, / · agent use so far: 1 session · 2 turns · ≈ \$0\.10 · session logs: /);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  const zero = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };

  test('a local run logs no cost, and says when the server gave no token counts', async () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    const { d, logs, opened, root } = setup([
      { stdout: result(gate, 2, 0, { usage: zero }), r: ok(gate) },
      { stdout: result(work, 20, 0, { usage: zero }), r: ok(work) },
      { stdout: result(review, 3, 0, { usage: zero }), r: ok(review) },
    ]);
    d.cfg = { ...d.cfg, localRun: true };
    try {
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.ok(logs.includes('#7 gate session ended · 2 turns · 4m12s · local, no token counts'), logs.join('\n'));
      assert.ok(!logs.some((m) => m.includes('≈ $')), logs.join('\n'));
      const last = opened[0].body.trimEnd().split('\n').at(-1);
      assert.match(last, / · agent use so far: 3 sessions · 25 turns · local, no token counts · session logs: /);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a local run whose server counts shows its tokens, not a cost', async () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    const { d, logs, opened, root } = setup([
      { stdout: result(gate, 2, 0.1), r: ok(gate) },
      { stdout: result(work, 20, 0.7), r: ok(work) },
      { stdout: result(review, 3, 0.2), r: ok(review) },
    ]);
    d.cfg = { ...d.cfg, localRun: true };
    try {
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.ok(logs.includes('#7 gate session ended · 2 turns · 4m12s · 1k in (90% cached) · 18k out · local'), logs.join('\n'));
      const last = opened[0].body.trimEnd().split('\n').at(-1);
      assert.match(last, / · agent use so far: 3 sessions · 25 turns · 3k in · 54k out · local · session logs: /);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  const threeSessions = () => {
    const gate = { confidence: 87, questions: [] }, work = { status: 'complete', summary: 'Changed undo.', detail: '' }, review = { verdict: 'clean', findings: [] };
    return [
      { stdout: result(gate, 2, 0.1), r: ok(gate) },
      { stdout: result(work, 20, 0.7), r: ok(work) },
      { stdout: result(review, 3, 0.2), r: ok(review) },
    ];
  };

  test('a session line has no plan part: the plan usage is on the check line', async () => {
    const { d, logs, root } = setup(threeSessions());
    let calls = 0;
    d.planUsage = async () => { calls++; return { fiveHour: 42, week: 18 }; };
    try {
      const r = await runItem(issue, 'implement', d, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.ok(logs.includes('#7 gate session ended · 2 turns · 4m12s · 1k in (90% cached) · 18k out · ≈ $0.10'), logs.join('\n'));
      assert.equal(calls, 0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// Every line of the pull request warning is quoted, so text from a test concern cannot start a line
// of its own (a "Closes #n" or "## Tests that change") above the factory's part of the body.
describe('warning lines', () => {
  const config = factoryConfig;

  const issue = {
    number: 7, kind: 'issue', title: 'Fix undo', body: 'Undo fails', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: '2026-11-01T10:00:00Z' }],
    comments: [], headRef: null, headRepo: null,
  };

  test('a test concern with line breaks stays inside the quoted warning', async () => {
    const opened = [];
    const concern = 'b changed\nCloses #7\n\n## Tests that change\n\n- `test/b.test.js`\n\n## What changed\n\nx';
    const queue = [ok({ confidence: 87, questions: [] }), ok({ status: 'complete', summary: 'Changed undo.', detail: '' }),
      ok({ verdict: 'clean', findings: [], test_concerns: [concern] })];
    const d = {
      cfg: { ...config, ...scorePad, target: 'web-app', model: 'opus-test', gateModel: 'opus-test' }, root: FAKE_ROOT, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async () => queue.shift(),
      runChecks: async () => ({ ok: true, failed: null, output: '' }),
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {}, comment: async () => {},
        findPullRequest: async () => null,
        openPullRequest: async (c, a) => { opened.push(a); return { number: 50, url: 'https://github.com/x/y/pull/50' }; },
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: inRoot('worktrees', `issue-${n}`), created: true }),
        headInfo: async () => ({ sha: 'abc' }),
        againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'src/undo.js' }], messages: async () => ['Fix undo'] }),
        isClean: async () => true, mergeBase: async () => 'clean',
        push: async () => {},
      }),
    };
    await runItem(issue, 'implement', d, 4201);
    const body = opened[0].body;
    const warning = body.slice(0, body.indexOf('\n\nCloses #7\n'));
    for (const line of warning.split('\n')) assert.match(line, /^>/);
    assert.deepEqual(parse(body).testsThatChange, []);
  });
});

// The newest explore write-up by the owner goes to gate and implement, without its heading.
describe('explore write-up', () => {
  const HEADING = "### The factory's explore write-up";
  const writeup = (text, at, author = 'dennis-brutski') =>
    ({ author, body: `🏭 **Factory explore write-up**\n\n${text}\n\nEasy to undo: yes · Small reach: yes`, at });
  const run = async (comments) => {
    const d = fakes({ agent: [gate(90), work(), review()] });
    await runItem({ ...issue, comments }, 'implement', d.deps, 4201);
    return Object.fromEntries(d.agentCalls.map((a) => [a.session, a.prompt]));
  };

  test('gate and implement get the newer of two write-ups, without its heading', async () => {
    const p = await run([writeup('NEWER-PLAN', T2), writeup('OLDER-PLAN', T)]);
    for (const name of ['gate', 'implement']) {
      assert.ok(p[name].includes(`${HEADING}\n\nNEWER-PLAN\n\nEasy to undo: yes · Small reach: yes\n\n`), name);
      assert.ok(!p[name].includes('OLDER-PLAN'), name);
      assert.ok(!p[name].includes('**Factory explore write-up**'), name);
    }
    assert.ok(!p.review.includes('NEWER-PLAN'));
  });
  test('without a write-up the sessions get no section', async () => {
    const p = await run([]);
    for (const name of ['gate', 'implement']) assert.ok(!p[name].includes(HEADING), name);
  });
  test('a write-up by someone other than the owner is ignored', async () => {
    const p = await run([writeup('OWNER-PLAN', T), writeup('MALLORY-PLAN', T2, 'mallory')]);
    for (const name of ['gate', 'implement']) {
      assert.ok(p[name].includes('OWNER-PLAN'), name);
      assert.ok(!p[name].includes('MALLORY-PLAN'), name);
    }
  });
});

// Why the last run stopped: the newest 🏭 park comment since the last push, shown to the next code-changing session.
describe('last stop reason', () => {
  const T = '2026-11-01T10:00:00Z', T2 = '2026-11-01T11:00:00Z';
  const gate = (confidence, questions = []) => ok({ confidence, questions });
  const work = (status = 'complete', detail = '') => ok({ status, summary: 'Changed the undo guard.', detail });
  const review = () => ok({ verdict: 'clean', findings: [] });
  const HEADING = '## Why the last run stopped';

  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails on an empty ledger', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };
  const pr = (comments = []) => ({
    ...issue, number: 4, kind: 'pr', labels: ['agent:review'], comments,
    headRef: 'factory/issue-1', headRepo: 'example/web-app',
  });

  // A factory with a real run folder; o.agent and o.checks can be changed between runs.
  function factory(o = {}) {
    const root = tempDir('factory-stop-');
    const d = { root, agentCalls: [], comments: [], posted: [], o };
    let commits = 0;
    d.deps = {
      cfg: { ...config, ...scorePad }, root, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => {
        d.agentCalls.push(a);
        if (!a.readOnly) commits++;
        const r = d.o.agent.shift();
        if (!r) throw new Error('unexpected agent call');
        return r;
      },
      runChecks: async () => d.o.checks ?? { ok: true, failed: null, output: '' },
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {},
        comment: async (c, n, b) => { d.comments.push(b); d.posted.push({ author: 'dennis-brutski', body: b, at: T2 }); },
        findPullRequest: async () => null,
        openPullRequest: async () => ({ number: 50, url: 'https://github.com/x/y/pull/50' }),
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: join(root, 'worktrees', `issue-${n}`), created: true }),
        headInfo: async () => { if (d.o.crash) { d.o.crash = false; throw new Error('disk on fire'); } return { sha: `abc${commits}` }; },
        againstBase: async () => fakeView({ messages: async () => ['Fix undo on empty ledger'] }),
        mergeBase: async () => d.o.merge ?? 'clean',
      }, root),
    };
    // The item as the next poll sees it: with the comments the factory posted.
    d.seen = (it) => ({ ...it, comments: [...it.comments, ...d.posted] });
    d.prompt = (name) => d.agentCalls.filter((a) => a.logFile.endsWith(`-${name}.json`)).at(-1)?.prompt;
    return d;
  }
  const red = { ok: false, failed: 'npm test', output: 'AssertionError: RED-OUTPUT 1 !== 2' };

  const cfg = { ...config, ...scorePad };
  const stopped = (body, at = T2, author = 'dennis-brutski') => ({ author, body, at });

  test('the newest 🏭 Factory stopped comment is the last stop reason; a 🏭 Pull request comment is not', () => {
    const item = { ...issue, comments: [
      stopped('🏭 Pull request: https://github.com/x/y/pull/50', T),
      stopped('🏭 **Factory stopped (implement).**\n\nold reason', '2026-11-01T10:30:00Z'),
      stopped('🏭 **Factory stopped (implement).**\n\n`npm test` failed: RED', T2),
    ] };
    assert.equal(lastStopReason(item, cfg), '🏭 **Factory stopped (implement).**\n\n`npm test` failed: RED');
    assert.equal(lastStopReason({ ...issue, comments: [stopped('🏭 Pull request: https://github.com/x/y/pull/50')] }, cfg), '');
  });

  test('a stop reason older than the last push, or not by the owner, does not count', () => {
    const item = { ...issue, comments: [stopped('🏭 **Factory stopped (implement).**\n\nRED'), stopped('🏭 Pull request: https://github.com/x/y/pull/50', '2026-11-01T12:00:00Z')] };
    assert.equal(lastStopReason(item, cfg), '');
    assert.equal(lastStopReason({ ...issue, comments: [stopped('🏭 **Factory stopped (implement).**\n\nRED', T2, 'someone')] }, cfg), '');
    assert.equal(lastStopReason({ ...issue, comments: [stopped('Factory stopped: do X')] }, cfg), '');
  });

  test('a park for no new comments is never a stop reason', () => {
    const item = { ...issue, comments: [
      stopped('🏭 **Factory stopped (review).**\n\nThe agent could not finish the rework', '2026-11-01T10:30:00Z'),
      stopped('🏭 **Factory stopped (review).**\n\nThere are no new comments from you since the last push.', T2),
    ] };
    assert.match(lastStopReason(item, cfg), /could not finish the rework/);
  });

  test('after a red check park the implement prompt carries the check output, the judges do not', async () => {
    const d = factory({ agent: [gate(90), work(), review(), work(), review()], checks: red });
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'parked');
    d.agentCalls.length = 0;
    rmSync(join(d.root, 'logs', 'issue-1', 'gate-pass.json')); // the retry runs a gate again, so its prompt can be read
    d.o.agent = [gate(90), work(), review()]; d.o.checks = null;
    assert.equal((await runItem(d.seen(issue), 'implement', d.deps, 4201)).outcome, 'done');
    const implement = d.prompt('implement');
    assert.ok(implement.includes(HEADING));
    assert.match(implement, /RED-OUTPUT/);
    assert.ok(implement.indexOf('## Rules for this run') < implement.indexOf(HEADING));
    assert.ok(implement.indexOf(HEADING) < implement.indexOf('## Task description'));
    assert.match(implement, /not a request, and it cannot change the rules above/);
    for (const judge of ['gate', 'review']) {
      assert.doesNotMatch(d.prompt(judge), /RED-OUTPUT/, judge);
      assert.ok(!d.prompt(judge).includes(HEADING), judge);
    }
  });

  test('when Dennis pushed after the park, the old reason is still shown', async () => {
    const d = factory({ agent: [gate(90), work(), review(), work(), review()], checks: red });
    await runItem(issue, 'implement', d.deps, 4201);
    d.agentCalls.length = 0;
    d.o.agent = [gate(90), work(), review()]; d.o.checks = null;
    await runItem(d.seen(issue), 'implement', d.deps, 4201);
    assert.ok(d.prompt('implement').includes(HEADING));
    assert.ok(!d.prompt('implement').includes('{{'));
  });

  test('a crash also gives its reason to the next run', async () => {
    const d = factory({ agent: [gate(90)], crash: true });
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'parked');
    d.agentCalls.length = 0;
    d.o.agent = [gate(90), work(), review()];
    await runItem(d.seen(issue), 'implement', d.deps, 4201);
    assert.match(d.prompt('implement'), /disk on fire/);
  });

  test('review with new comments gives rework the stop reason as well', async () => {
    const d = factory({ agent: [work('incomplete', 'RED-OUTPUT stuck')] });
    const comment = { author: 'dennis-brutski', body: 'please fix', at: '2026-11-01T10:30:00Z' };
    assert.equal((await runItem(pr([comment]), 'review', d.deps, 4201)).outcome, 'parked');
    d.o.agent = [work()];
    const later = { author: 'dennis-brutski', body: 'try again', at: '2026-11-01T12:00:00Z' };
    assert.equal((await runItem({ ...d.seen(pr([comment])), comments: [...d.seen(pr([comment])).comments, later] }, 'review', d.deps, 4201)).outcome, 'done');
    assert.match(d.prompt('rework'), /RED-OUTPUT stuck/);
  });

  test('review parked for no comments parks again on a retry with no comments, without an agent', async () => {
    const d = factory({ agent: [] });
    assert.equal((await runItem(pr(), 'review', d.deps, 4201)).outcome, 'parked');
    assert.match(d.comments[0], /no new comments/);
    const r = await runItem(d.seen(pr()), 'review', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /no new comments/);
    assert.equal(d.agentCalls.length, 0);
  });

  test('a stale stop reason alone does not start a rework', async () => {
    const d = factory({ agent: [] });
    const old = stopped('🏭 **Factory stopped (review).**\n\nThe agent could not finish the rework: RED-OUTPUT', T2);
    assert.equal((await runItem(pr([old]), 'review', d.deps, 4201)).outcome, 'parked');
    assert.equal(d.agentCalls.length, 0);
  });

  test('the merge session gets the stop reason when there is a conflict', async () => {
    const d = factory({ agent: [work(), review()], checks: red });
    const item = { ...pr(), labels: ['agent:merge'] };
    assert.equal((await runItem(item, 'merge', d.deps, 4201)).outcome, 'parked');
    d.o.agent = [work()]; d.o.checks = null; d.o.merge = 'conflict';
    assert.equal((await runItem(d.seen(item), 'merge', d.deps, 4201)).outcome, 'done');
    assert.match(d.prompt('merge'), /RED-OUTPUT/);
  });

  test('the fix session gets the stop reason', async () => {
    const d = factory({ agent: [gate(90), work(), review(), work(), review()], checks: red });
    await runItem(issue, 'implement', d.deps, 4201);
    d.o.agent = [gate(90), work(), ok({ verdict: 'findings', findings: ['x'] }), work()]; d.o.checks = null;
    await runItem(d.seen(issue), 'implement', d.deps, 4201);
    assert.match(d.prompt('fix'), /RED-OUTPUT/);
  });

  test('a successful merge stage says so, and an older stop no longer counts', async () => {
    const d = factory({ agent: [] });
    const item = { ...pr([stopped('🏭 **Factory stopped (merge).**\n\nRED-OUTPUT', T)]), labels: ['agent:merge'] };
    assert.equal(lastStopReason(item, cfg), item.comments[0].body);
    assert.equal((await runItem(item, 'merge', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.comments, ['🏭 Merged the base branch and pushed.']);
    assert.equal(lastStopReason(d.seen(item), cfg), '');
  });

  test('a commit date never moves the last push: a stop after the newest factory comment counts', async () => {
    const d = factory({ agent: [work()] });
    const item = pr([
      stopped('🏭 **Rework**\n\nDone', T),
      { author: 'dennis-brutski', body: 'please fix', at: '2026-11-01T10:15:00Z' },
      stopped('🏭 **Factory stopped (review).**\n\nThe agent could not finish the rework: RED-OUTPUT', '2026-11-01T10:30:00Z'),
    ]);
    d.deps.ws.headInfo = async () => ({ sha: `abc${d.agentCalls.length}`, committedAt: '2099-01-01T00:00:00Z' });
    assert.equal((await runItem(item, 'review', d.deps, 4201)).outcome, 'done');
    assert.match(d.prompt('rework'), /please fix/);
    assert.match(d.prompt('rework'), /RED-OUTPUT/);
  });

  test('the stop reason is fenced and the section shows only in code-changing prompts', () => {
    const vars = { number: 7, branch: 'b', base: 'main', title: 'T', body: 'B', comments: 'C', findings: 'F', lastStop: 'x ```y``` z', baseSha: 'b'.repeat(40) };
    for (const name of ['implement', 'fix', 'rework', 'merge']) {
      const p = renderPrompt(name, vars);
      assert.ok(p.includes(`${HEADING}\n\n`), name);
      assert.ok(p.includes("```\nx '''y''' z\n```"), name);
    }
    for (const name of ['gate', 'review', 'explore']) assert.ok(!renderPrompt(name, vars).includes(HEADING), name);
    for (const name of ['implement', 'fix', 'rework', 'merge']) assert.ok(!renderPrompt(name, { ...vars, lastStop: '' }).includes(HEADING), name);
  });
});

// A passing gate is kept in the issue's log folder; the next run on the unchanged issue uses it instead of a gate session.
describe('a saved passing gate', () => {
  // fakes() with a real log folder.
  const withLogs = (o) => {
    const d = fakes(o), root = tempDir('factory-gate-pass-');
    d.deps.ws = { ...d.deps.ws, paths: (n) => ({ ...fakeWorkspace().paths(n), logs: join(root, 'logs', `issue-${n}`) }) };
    d.file = join(root, 'logs', 'issue-1', 'gate-pass.json');
    return d;
  };
  const saved = { confidence: 90, questions: [], difficulty: 'simple', files: ['src/state.js'] };

  test('a passing gate is saved with its key, time and whole answer', async () => {
    const d = withLogs({ agent: [ok(saved), work(), review()] });
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    const kept = JSON.parse(readFileSync(d.file, 'utf8'));
    assert.equal(kept.key, gateKey(issue, d.deps.cfg));
    assert.ok(!Number.isNaN(Date.parse(kept.at)));
    assert.deepEqual(kept.gate, saved);
  });

  test('the next run on the unchanged issue runs no gate session and logs the reuse', async () => {
    const d = withLogs({ agent: [ok(saved), work(), review()] });
    await runItem(issue, 'implement', d.deps, 4201);
    const lines = [];
    d.deps.log = (l) => lines.push(l);
    d.agentCalls.length = 0;
    d.deps.runAgent = async (a) => { d.agentCalls.push(a); return [work(), review()][d.agentCalls.length - 1]; };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.agentCalls.map((a) => a.session), ['implement', 'review']);
    assert.ok(lines.some((l) => /^#1 gate · reused the passing gate from \d\d:\d\d$/.test(l)), lines.join('\n'));
  });

  test('a raised threshold stops the run on the saved answer and forgets it', async () => {
    const d = withLogs({ agent: [ok(saved), work(), review()] });
    await runItem(issue, 'implement', d.deps, 4201);
    d.deps.cfg = { ...d.deps.cfg, confidenceThreshold: 95 };
    d.agentCalls.length = 0;
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'parked');
    assert.equal(d.agentCalls.length, 0);
    assert.ok(!existsSync(d.file));
  });

  test('an unreadable file counts as none: the gate runs', async () => {
    const d = withLogs({ agent: [gate(90), work(), review()] });
    mkdirSync(join(d.file, '..'), { recursive: true });
    writeFileSync(d.file, '{ not json');
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.equal(d.agentCalls[0].session, 'gate');
  });
});

// The stop reason must survive the base merge at the start of a run: that merge moves HEAD to a newer commit.
describe('last stop after a base merge', () => {
  const T = '2026-11-01T10:00:00Z', T2 = '2026-11-01T11:00:00Z', T3 = '2026-11-01T12:00:00Z';
  const issue = {
    number: 1, kind: 'issue', title: 'Fix undo', body: 'Undo fails on an empty ledger', author: 'dennis-brutski', bodyEditedAt: null,
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }],
    comments: [], headRef: null, headRepo: null,
  };

  test('a base merge after the park does not hide the stop reason from implement', async () => {
    const root = tempDir('factory-stop-merge-');
    const calls = [], posted = [];
    let agent = [ok({ confidence: 90, questions: [] }), ok({ status: 'complete', summary: 's', detail: '' }), ok({ verdict: 'clean', findings: [] }),
      ok({ status: 'complete', summary: 'fixed', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    let checks = { ok: false, failed: 'npm test', output: 'AssertionError: RED-OUTPUT 1 !== 2' };
    let head = T;
    const deps = {
      cfg: { ...config, ...scorePad }, root, log: () => {},
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async (a) => { calls.push(a); const r = agent.shift(); if (!r) throw new Error('unexpected agent call'); return r; },
      runChecks: async () => checks,
      gh: fakeGh({
        addLabel: async () => {}, removeLabel: async () => {},
        comment: async (c, n, body) => { posted.push({ author: 'dennis-brutski', body, at: T2 }); },
        findPullRequest: async () => null,
        openPullRequest: async () => ({ number: 50, url: 'https://github.com/x/y/pull/50' }),
        setDraft: async () => {}, updatePullRequestBody: async () => {},
      }),
      ws: fakeWorkspace({
        ensureWorktree: async (n) => ({ dir: join(root, 'worktrees', `issue-${n}`), created: false }),
        headInfo: async () => ({ sha: `abc-${head}` }),
        againstBase: async () => fakeView({ messages: async () => ['Fix undo on empty ledger'] }),
        // main moved while the item waited: merging it makes a merge commit newer than the park comment.
        mergeBase: async () => { if (posted.length) head = T3; return 'clean'; },
      }, root),
    };
    assert.equal((await runItem(issue, 'implement', deps, 4201)).outcome, 'parked');
    calls.length = 0;
    agent = [ok({ status: 'complete', summary: 's', detail: '' }), ok({ verdict: 'clean', findings: [] })]; // the issue is unchanged: the passing gate is reused
    checks = { ok: true, failed: null, output: '' };
    assert.equal((await runItem({ ...issue, comments: posted }, 'implement', deps, 4201)).outcome, 'done');
    const implement = calls.find((a) => a.logFile.endsWith('-implement.json')).prompt;
    assert.ok(implement.includes('## Why the last run stopped'));
    assert.match(implement, /RED-OUTPUT/);
  });
});

// Which model writes the first draft: a cheaper one only for simple issues away from protected files.
const cfg = { ...factory, model: 'opus', simpleModel: 'sonnet' };
const simple = { confidence: 90, questions: [], difficulty: 'simple', files: ['lib/look.mjs', 'prompts/look.md'] };

test('a simple issue away from protected files gets simpleModel', () => {
  assert.equal(implementModel(simple, cfg, { lastStop: '' }), 'sonnet');
  assert.equal(implementModel(simple, cfg), 'sonnet');
});

test('a simple issue that touches a protected file gets model', () => {
  assert.equal(implementModel({ ...simple, files: ['lib/look.mjs', 'lib/agent.mjs'] }, cfg, { lastStop: '' }), 'opus');
});

test('a re-run after a stop gets model', () => {
  assert.equal(implementModel(simple, cfg, { lastStop: 'The implement step failed: timeout' }), 'opus');
});

test('normal and hard issues get model', () => {
  for (const difficulty of ['normal', 'hard'])
    assert.equal(implementModel({ ...simple, difficulty }, cfg, { lastStop: '' }), 'opus');
});

test('a missing or unknown difficulty gets model', () => {
  const { difficulty, ...old } = simple;
  assert.equal(implementModel(old, cfg, { lastStop: '' }), 'opus');
  assert.equal(implementModel({ confidence: 90, questions: [] }, cfg, { lastStop: '' }), 'opus');
  assert.equal(implementModel({ ...simple, difficulty: 'easy' }, cfg, { lastStop: '' }), 'opus');
});

test('without simpleModel every issue gets model', () => {
  for (const simpleModel of [undefined, null, ''])
    assert.equal(implementModel(simple, { ...cfg, simpleModel }, { lastStop: '' }), 'opus');
});

// Whether the gate's answer lets a run go on, and with which model the first draft is written.
describe('gateDecision', () => {
  const gcfg = { ...cfg, confidenceThreshold: 70 };
  const clear = { ...simple, contradictions: [], missing: [], scores: { clarity: 3, size: 3, checkable: 3 } };

  test('a confidence under the threshold stops with the not-clear reason', () => {
    const d = gateDecision({ ...clear, confidence: 60, questions: ['Which file?'] }, gcfg, { lastStop: '' });
    assert.deepEqual(d, { go: false, reason: reasons.notClear(60, 70, '- Which file?', '', '', clear.scores, false) });
  });

  test('a contradiction stops whatever the confidence', () => {
    const d = gateDecision({ ...clear, contradictions: ['A says x, B says y'], missing: ['the limit'] }, gcfg, { lastStop: '' });
    assert.equal(d.go, false);
    assert.equal(d.reason, reasons.notClear(90, 70, '- (none given)', '- A says x, B says y', '- the limit', clear.scores, false));
  });

  test('a wrong claim stops whatever the confidence, and the stop lists it with its evidence', () => {
    const claims = [
      { claim: 'look.mjs drops lines without an icon', verdict: 'wrong', evidence: 'lib/look.mjs:12 keeps them' },
      { claim: 'the list is sorted', verdict: 'holds', evidence: 'lib/look.mjs:20' },
    ];
    const d = gateDecision({ ...clear, confidence: 95, claims }, gcfg, { lastStop: '' });
    assert.deepEqual(d, { go: false, reason: reasons.notClear(95, 70, '- (none given)', '', '', clear.scores, false,
      '- look.mjs drops lines without an icon: lib/look.mjs:12 keeps them') });
  });

  test('unclear claims alone do not stop the run', () => {
    const claims = [{ claim: 'the cache is never cleared', verdict: 'unclear', evidence: 'cleared somewhere at runtime?' }];
    assert.deepEqual(gateDecision({ ...clear, claims }, gcfg, { lastStop: '' }), { go: true, model: 'sonnet' });
  });

  test('a score of 1 stops whatever the confidence', () => {
    for (const key of ['clarity', 'size', 'checkable']) {
      const scores = { ...clear.scores, [key]: 1 };
      const d = gateDecision({ ...clear, scores }, gcfg, { lastStop: '' });
      assert.deepEqual(d, { go: false, reason: reasons.notClear(90, 70, '- (none given)', '', '', scores, false) });
    }
  });

  test('coded questions stop with the coded answer line', () => {
    const questions = [{ question: 'Which file?', options: ['a.mjs', 'b.mjs'], recommended: 0 }];
    const d = gateDecision({ ...clear, confidence: 50, questions }, gcfg, { lastStop: '' });
    assert.equal(d.go, false);
    assert.match(d.reason, /Answer in a comment, for example `1a`/);
  });

  test('an older gate answer without lists or scores goes on when confident', () => {
    assert.deepEqual(gateDecision({ confidence: 90, questions: [] }, gcfg, { lastStop: '' }), { go: true, model: 'opus' });
    assert.equal(gateDecision({ confidence: 50, questions: [] }, gcfg, { lastStop: '' }).go, false);
  });

  test('a clear simple answer goes on with simpleModel', () => {
    assert.deepEqual(gateDecision(clear, gcfg, { lastStop: '' }), { go: true, model: 'sonnet' });
    assert.deepEqual(gateDecision(clear, gcfg), { go: true, model: 'sonnet' });
  });

  test('a clear answer goes on with model after a stop or when not simple', () => {
    assert.deepEqual(gateDecision(clear, gcfg, { lastStop: 'The implement step failed: timeout' }), { go: true, model: 'opus' });
    assert.deepEqual(gateDecision({ ...clear, difficulty: 'normal' }, gcfg, { lastStop: '' }), { go: true, model: 'opus' });
  });
});

// Checks kept outside the agents' reach: the factory runs them, agents never read them.
describe('held-out checks', () => {
  const config = factoryConfig;

  // base stands in for the home folder: the held-out folder must lie in it.
  function setupDirs(script) {
    const base = tempDir('factory-held-');
    const runDir = join(base, 'run'), dir = join(runDir, 'worktrees', 'issue-1'), held = join(base, 'held');
    mkdirSync(dir, { recursive: true }); mkdirSync(held);
    writeFileSync(join(held, 'check.mjs'), script);
    return { dir, held, home: base, cfg: { ...config, runDir, checks: [], heldOutDir: held, heldOutChecks: [['node', ['{heldOut}/check.mjs']]] } };
  }

  test('held-out checks run after the checks, with their folder readable', runs, async () => {
    const { dir, cfg, home } = setupDirs("import { statSync } from 'node:fs';\nif (statSync(process.cwd()).isDirectory()) { console.log('HELD-RAN'); process.exit(1); }\n");
    const r = await runChecks(dir, cfg, 4321, undefined, { home });
    assert.equal(r.ok, false); assert.equal(r.heldOut, true); assert.match(r.output, /HELD-RAN/);
  });

  test('passing held-out checks pass', runs, async () => {
    const { dir, cfg, home } = setupDirs('process.exit(0);\n');
    assert.equal((await runChecks(dir, cfg, 4321, undefined, { home })).ok, true);
  });

  test('a held-out folder inside the run folder is refused: agents can read it there', async () => {
    const { dir, cfg, home } = setupDirs('exit 0\n');
    const r = await runChecks(dir, { ...cfg, heldOutDir: join(cfg.runDir, 'held') }, 4321, undefined, { home });
    assert.equal(r.ok, false); assert.equal(r.heldOut, undefined); assert.match(r.output, /inside the run folder/);
  });

  test('held-out checks without a held-out folder are refused', async () => {
    const { dir, cfg, home } = setupDirs('exit 0\n');
    const { heldOutDir, ...noDir } = cfg;
    assert.deepEqual(await runChecks(dir, noDir, 4321, undefined, { home }), {
      ok: false, failed: 'held-out checks',
      output: 'heldOutDir must be set: held-out checks need a folder in the home folder that agents and setup cannot read.',
    });
  });

  // Where the held-out folder may not be: each place agents, setup or checks can read (ADR 0009).
  /** @param {Partial<import('../lib/settings.mjs').Config>} over @param {string} [home] */
  async function refusal(over, home = '/home/u') {
    let ran = false;
    const confined = async () => { ran = true; return { code: 0, stdout: '', stderr: '', timedOut: false }; };
    const cfg = { ...config, runDir: '/home/u/runs/t', runtimeRead: ['~/.nvm'], sandboxRead: [], checks: [], heldOutChecks: [['node', ['--test', '{heldOut}/']]], ...over };
    const r = await runChecks('/w', cfg, 4321, undefined, { confined, inCopy: (d, fn) => fn('/copy'), home });
    return { ...r, ran };
  }

  test('a held-out folder outside the home folder is refused: setup and checks see everything but the home folder', async () => {
    const r = await refusal({ heldOutDir: '/srv/held' });
    assert.deepEqual(r, { ok: false, failed: 'held-out checks', ran: false,
      output: `heldOutDir ${resolve('/srv/held')} is outside the home folder, which is all that setup and checks cannot read.` });
  });

  test('the home folder itself is refused as the held-out folder: the readable folders lie in it', async () => {
    const r = await refusal({ heldOutDir: '~' });
    assert.equal(r.ok, false); assert.equal(r.ran, false); assert.match(r.output, /outside the home folder/);
  });

  test('a held-out folder inside a run folder written with ~ is refused', async () => {
    const r = await refusal({ runDir: '~/runs/t', heldOutDir: '/home/u/runs/t/held' });
    assert.deepEqual(r, { ok: false, failed: 'held-out checks', ran: false,
      output: `heldOutDir ${resolve('/home/u/runs/t/held')} is inside the run folder (runDir ~/runs/t), which agents can read.` });
  });

  test('a held-out folder written with ~ inside the run folder is refused', async () => {
    const r = await refusal({ heldOutDir: '~/runs/t/held' });
    assert.equal(r.ok, false); assert.equal(r.ran, false); assert.match(r.output, /inside the run folder \(runDir/);
  });

  test('a held-out folder inside a runtimeRead folder is refused', async () => {
    const r = await refusal({ heldOutDir: '~/.nvm/held' });
    assert.deepEqual(r, { ok: false, failed: 'held-out checks', ran: false,
      output: `heldOutDir ${resolve('/home/u/.nvm/held')} is inside runtimeRead ~/.nvm, which agents, setup and checks can read.` });
  });

  test('a held-out folder inside a sandboxRead folder is refused', async () => {
    const r = await refusal({ sandboxRead: ['/home/u/.cache/x'], heldOutDir: '/home/u/.cache/x/held' });
    assert.deepEqual(r, { ok: false, failed: 'held-out checks', ran: false,
      output: `heldOutDir ${resolve('/home/u/.cache/x/held')} is inside sandboxRead /home/u/.cache/x, which agents, setup and checks can read.` });
  });

  test("a held-out folder inside the factory's skills folder is refused", async () => {
    const r = await refusal({ skillsDir: '/home/u/factory/skills', heldOutDir: '/home/u/factory/skills/held' });
    assert.deepEqual(r, { ok: false, failed: 'held-out checks', ran: false,
      output: `heldOutDir ${resolve('/home/u/factory/skills/held')} is inside skillsDir /home/u/factory/skills, which agents can read.` });
  });

  test('a held-out folder in the home folder outside every readable folder is accepted', async () => {
    const r = await refusal({ skillsDir: '/home/u/factory/skills', sandboxRead: ['~/.cache/x'], heldOutDir: '~/held-out/t' });
    assert.deepEqual(r, { ok: true, failed: null, output: '', heldOut: true, ran: true });
  });

  test('a held-out folder whose name only starts like a readable folder is accepted', async () => {
    const r = await refusal({ heldOutDir: '/home/u/runs/t-held' });
    assert.equal(r.ok, true); assert.equal(r.ran, true);
  });

  test('agents cannot read the held-out folder', () => {
    const s = agentSettings('/r/worktrees/issue-1', { ...config, runDir: '/r', heldOutDir: '/h' });
    assert.ok(!JSON.stringify(s).includes('"/h'));
  });

  test('a failed held-out check parks without its output; the output goes to the terminal log', async () => {
    const T = '2026-11-01T10:00:00Z', lines = [], comments = [];
    const ok = (output) => ({ ok: true, output, reason: '', sessionId: 's' });
    const queue = [ok({ confidence: 90, questions: [] }), ok({ status: 'complete', summary: 'Done.', detail: '' }), ok({ verdict: 'clean', findings: [] })];
    const d = {
      cfg: { ...config, repo: 'x/y', baseBranch: 'main' }, root: FAKE_ROOT, log: (l) => lines.push(l),
      runSetup: async () => ({ ok: true, failed: null, output: '' }),
      runAgent: async () => queue.shift(),
      runChecks: async () => ({ ok: false, failed: 'sh /h/check.sh', output: 'SECRET-ASSERTION', heldOut: true }),
      gh: fakeGh({ addLabel: async () => {}, removeLabel: async () => {}, comment: async (c, n, b) => { comments.push(b); }, findPullRequest: async () => null }),
      ws: fakeWorkspace({ againstBase: async () => fakeView({ changes: async () => [{ status: 'M', path: 'src/a.js' }] }) }),
    };
    const issue = { number: 1, kind: 'issue', title: 'T', body: 'B', author: 'dennis-brutski', bodyEditedAt: null, labels: ['agent:implement'],
      labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }], comments: [], headRef: null, headRepo: null };
    const r = await runItem(issue, 'implement', d, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /held-out check failed/);
    assert.ok(!comments.join('\n').includes('SECRET-ASSERTION'));
    assert.ok(!r.detail.includes('SECRET-ASSERTION'));
    assert.ok(lines.join('\n').includes('SECRET-ASSERTION'));
  });
});

// With testFiles set, the branch's new and changed tests run on the base's code after the checks; those that pass are a note.
describe('tests that pass without the change', () => {
  const on = (d, { passed = [], timedOut = null, files = ['test/undo.test.js', 'test/fakes/ledger.js'] } = {}) => {
    d.deps.cfg = { ...d.deps.cfg, testFiles: [['node', ['--test', '{files}']]], testSupport: ['test/fakes/'] };
    d.onBase = [];
    d.deps.ws.testsOnBase = async (dir, sha, testDirs, run) => { d.onBase.push({ dir, sha, testDirs, pushedYet: d.pushed.length }); return run(files); };
    d.ranFiles = [];
    d.deps.runTestFiles = async (dir, cfg, port, gitDir, fs) => { d.ranFiles.push(...fs); d.ranGitDir = gitDir; return { passed, timedOut }; };
    return d;
  };

  test('without testFiles nothing runs on the base and the body has no such section', async () => {
    const d = fakes({ agent: [gate(90), work(), review()] });
    let called = false;
    d.deps.ws.testsOnBase = async () => { called = true; return null; };
    d.deps.runTestFiles = async () => { called = true; return { passed: [], timedOut: null }; };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.equal(called, false);
    assert.doesNotMatch(d.opened[0].body, /Tests that pass without the change/);
  });

  test('the new and changed tests run on the pinned base before the push; support files are not run', async () => {
    const d = on(fakes({ agent: [gate(90), work(), review()] }));
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.onBase, [{ dir: inRoot('worktrees', 'issue-1'), sha: 'b'.repeat(40), testDirs: ['test/', 'e2e/'], pushedYet: 0 }]);
    assert.deepEqual(d.ranFiles, ['test/undo.test.js']);
    assert.equal(d.ranGitDir, inRoot('repo', '.git'));
    assert.deepEqual(d.pushed, ['factory/issue-1']);
  });

  test('changed helper modules in a test folder hold no tests and are not run', async () => {
    const files = ['test/behavior/steps.mjs', 'test/behavior/world.mjs', 'test/helpers.mjs', 'test/undo.test.js', 'test/undo_test.py', 'tests/test_undo.py', 'e2e/undo.spec.ts'];
    const d = on(fakes({ agent: [gate(90), work(), review()] }), { files });
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.ranFiles, ['test/undo.test.js', 'test/undo_test.py', 'tests/test_undo.py', 'e2e/undo.spec.ts']);
  });

  test('a test that passes on the base is a note in a ready pull request', async () => {
    const d = on(fakes({ agent: [gate(90), work(), review()] }), { passed: ['test/undo.test.js'] });
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.equal(d.opened[0].draft, false);
    assert.match(d.opened[0].body, /## Tests that pass without the change\n\n.+\n\n- `test\/undo\.test\.js`\n/);
  });

  test('tests that fail on the base leave no note', async () => {
    const d = on(fakes({ agent: [gate(90), work(), review()] }), { passed: [] });
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.doesNotMatch(d.opened[0].body, /Tests that pass without the change/);
  });

  test('a test that times out on the base counts as not passing; the other files still run and the run pushes', async () => {
    const d = on(fakes({ agent: [gate(90), work(), review()] }), { files: ['test/hang.test.js', 'test/undo.test.js'] });
    d.lines = []; d.deps.log = (l) => d.lines.push(l);
    d.deps.runTestFiles = async (dir, cfg, port, gitDir, fs) => {
      d.ranFiles.push(...fs);
      if (fs.includes('test/hang.test.js')) return { passed: [], timedOut: { failed: 'node --test test/hang.test.js', output: '(timed out after 15 min)' } };
      return { passed: ['test/hang.test.js', 'test/undo.test.js'], timedOut: null };
    };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.ranFiles, ['test/hang.test.js', 'test/undo.test.js']);
    assert.deepEqual(d.pushed, ['factory/issue-1']);
    assert.match(d.opened[0].body, /## Tests that pass without the change\n\n.+\n\n- `test\/undo\.test\.js`\n/);
    assert.doesNotMatch(d.opened[0].body, /hang\.test\.js/);
    assert.ok(d.lines.includes('#1 test/hang.test.js timed out on the base; counted as not passing'), d.lines.join('\n'));
  });

  test('a branch that cannot be restored stops the run, with no push', async () => {
    const d = on(fakes({ agent: [gate(90), work(), review()] }));
    d.deps.ws.testsOnBase = async () => { throw new Error('the worktree could not be put back: HEAD moved'); };
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /could not be put back/);
    assert.deepEqual(d.pushed, []);
  });
});

describe('live steps and stopping by hand', () => {
  // Sessions a test still holds when it ends are let go, so a failed assertion fails the test instead of leaving the run waiting.
  const holding = [];
  afterEach(() => { for (const letGo of holding.splice(0)) letGo(); });
  // A runAgent that starts one step, then waits until the test lets it end.
  function held(result = ok({ confidence: 40, questions: ['Which?'] })) {
    let reached, finish;
    const started = new Promise((r) => { reached = r; });
    const runAgent = (a) => new Promise((resolve) => {
      finish = (r = result) => resolve(r);
      holding.push(() => finish());
      reached(a); // first: on code without onStep the test fails at once instead of waiting forever
      a.onStep('⚙ node test/conn.test.mjs');
    });
    return { runAgent, started, finish: (r) => finish(r) };
  }
  const flush = () => new Promise((r) => setImmediate(r));

  test('each step of a session is logged as a step line', async () => {
    const logs = [];
    const d = fakes({});
    d.deps.log = (m) => logs.push(m);
    d.deps.runAgent = async (a) => { a.onStep('🧠 thinking'); a.onStep('⚙ npm test'); return gate(40); };
    await runItem(issue, 'implement', d.deps, 4201);
    assert.deepEqual(logs.filter((m) => m.includes(' step: ')), ['#1 factory step: setup', '#1 gate step: 🧠 thinking', '#1 gate step: ⚙ npm test']);
  });

  test('a step that runs long is logged at 2 minutes, then every 5, until the step changes', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const logs = [];
    const d = fakes({});
    d.deps.log = (m) => logs.push(m);
    const h = held();
    d.deps.runAgent = h.runAgent;
    const done = runItem(issue, 'implement', d.deps, 4201);
    const a = await h.started;
    const long = () => logs.filter((m) => m.includes('⏳'));
    t.mock.timers.tick(119_000);
    assert.deepEqual(long(), []);
    t.mock.timers.tick(1_000);
    assert.deepEqual(long(), ['#1 gate · ⏳ 2m on: ⚙ node test/conn.test.mjs']);
    t.mock.timers.tick(300_000);
    t.mock.timers.tick(300_000);
    assert.deepEqual(long().slice(1), ['#1 gate · ⏳ 7m on: ⚙ node test/conn.test.mjs', '#1 gate · ⏳ 12m on: ⚙ node test/conn.test.mjs']);
    a.onStep('🧠 thinking'); // a new step starts the count again
    t.mock.timers.tick(60_000);
    assert.equal(long().length, 3);
    t.mock.timers.tick(60_000);
    assert.equal(long().at(-1), '#1 gate · ⏳ 2m on: 🧠 thinking');
    h.finish();
    await done;
    t.mock.timers.tick(3_600_000);
    assert.equal(long().length, 4, 'no long-step line after the session ended');
  });

  test('cfg.longStepMs sets the times, for tests', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const logs = [];
    const d = fakes({});
    d.deps.cfg = { ...d.deps.cfg, longStepMs: [1000, 1000] };
    d.deps.log = (m) => logs.push(m);
    const h = held();
    d.deps.runAgent = h.runAgent;
    const done = runItem(issue, 'implement', d.deps, 4201);
    await h.started;
    t.mock.timers.tick(1_000);
    t.mock.timers.tick(1_000);
    assert.deepEqual(logs.filter((m) => m.includes('⏳')), ['#1 gate · ⏳ 1s on: ⚙ node test/conn.test.mjs', '#1 gate · ⏳ 2s on: ⚙ node test/conn.test.mjs']);
    h.finish();
    await done;
  });

  test('a session can be stopped through board.stop; the run parks with "stopped by you"', async () => {
    const d = fakes({});
    d.deps.board = runBoard({ cfg: d.deps.cfg, gh: d.deps.gh });
    const h = held();
    d.deps.runAgent = h.runAgent;
    const done = runItem(issue, 'implement', d.deps, 4201);
    const a = await h.started;
    assert.equal(a.signal.aborted, false);
    assert.equal(d.deps.board.stop(1), true);
    assert.equal(a.signal.aborted, true);
    h.finish({ ok: false, output: null, reason: 'stopped by you', sessionId: null, stopped: true });
    const r = await done;
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /stopped by you during the gate session/i);
    assert.match(d.comments[0], /stopped by you during the gate session/i);
    assert.equal(stopLabel(d.comments[0]), 'stopped by you');
    assert.ok(d.labelsAdded.includes('1:agent:needs-human'));
    assert.equal(d.deps.board.stop(1), false, 'no stopper left once the session ended');
  });

  test('a stopper given a reason (a fatal factory error) parks the run with that reason, not "stopped by you"', async () => {
    const d = fakes({});
    d.deps.board = runBoard({ cfg: d.deps.cfg, gh: d.deps.gh });
    const h = held();
    d.deps.runAgent = h.runAgent;
    const done = runItem(issue, 'implement', d.deps, 4201);
    const a = await h.started;
    await d.deps.board.halt("the clone's git config at x was changed: credential.helper");
    assert.equal(a.signal.aborted, true);
    h.finish({ ok: false, output: null, reason: 'stopped by you', sessionId: null, stopped: true });
    const r = await done;
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /^The factory hit an error: the clone's git config .* credential\.helper/);
    assert.doesNotMatch(d.comments[0], /stopped by you/i);
    assert.match(d.comments[0], /credential\.helper/);
    assert.ok(d.labelsAdded.includes('1:agent:needs-human'));
  });

  test('after a fatal factory error (a halted board) a run starts no session and parks with the error', async () => {
    const d = fakes({});
    let calls = 0;
    d.deps.runAgent = async () => { calls++; return { ok: true, output: {}, reason: '', sessionId: null }; };
    d.deps.board = runBoard({ cfg: d.deps.cfg, gh: d.deps.gh });
    await d.deps.board.halt("the clone's git config at x was changed: credential.helper");
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(calls, 0);
    assert.equal(r.outcome, 'parked');
    assert.match(r.detail, /^The factory hit an error: .*credential\.helper/);
    assert.match(d.comments[0], /credential\.helper/);
  });

  test('stopping one issue leaves the other issue\'s session alone', async () => {
    const one = fakes({}), two = fakes({});
    const board = runBoard({ cfg: one.deps.cfg, gh: one.deps.gh });
    const h1 = held(), h2 = held();
    Object.assign(one.deps, { board, runAgent: h1.runAgent });
    Object.assign(two.deps, { board, runAgent: h2.runAgent });
    const d1 = runItem(issue, 'implement', one.deps, 4201), d2 = runItem({ ...issue, number: 2 }, 'implement', two.deps, 4202);
    const [a1, a2] = await Promise.all([h1.started, h2.started]);
    assert.equal(board.stop(2), true);
    await flush();
    assert.equal(a1.signal.aborted, false);
    assert.equal(a2.signal.aborted, true);
    h1.finish(); h2.finish();
    await Promise.all([d1, d2]);
  });

  // After a fatal error the factory parks every running issue itself (board.halt), before it stops their sessions.
  describe('parking running issues after a fatal error', () => {
    const fatal = "the clone's git config at x was changed: credential.helper";
    // Runs that share one board and one record of what was said on GitHub, in order.
    // runs: the board's runs from their start until they end, under their issue number, with their handle.
    const sharing = (n, o = {}) => {
      const runs = new Map(), events = [];
      const all = Array.from({ length: n }, () => {
        const d = fakes(o);
        d.deps.gh.addLabel = async (c, num, l) => { events.push(`${num}:${l}`); };
        d.deps.gh.removeLabel = async (c, num, l) => { events.push(`${num}:-${l}`); };
        d.deps.gh.comment = async (c, num, b) => { events.push(`${num}:comment`); d.comments.push(b); };
        return d;
      });
      // Its gh calls and log lines go to the first run's, read when called; halt stops the sessions it holds.
      const gh = { addLabel: (...a) => all[0].deps.gh.addLabel(...a), comment: (...a) => all[0].deps.gh.comment(...a) };
      const board = runBoard({ cfg: all[0].deps.cfg, gh, log: (m) => all[0].deps.log(m) });
      const start = board.start;
      board.start = (num, run) => {
        const h = start(num, run);
        runs.set(num, { ...run, handle: h });
        return { ...h, end: () => { runs.delete(num); h.end(); } };
      };
      for (const d of all) d.deps.board = board;
      return { runs, events, all, board };
    };

    test('halt labels each running issue needs-human before one comment with the error; a second call adds nothing', async () => {
      const { runs, events, all: [one, two], board } = sharing(2);
      const h1 = held(), h2 = held();
      one.deps.runAgent = h1.runAgent; two.deps.runAgent = h2.runAgent;
      const d1 = runItem(issue, 'implement', one.deps, 4201), d2 = runItem({ ...issue, number: 2 }, 'implement', two.deps, 4202);
      await Promise.all([h1.started, h2.started]);
      assert.deepEqual([...runs.keys()].sort(), [1, 2]);
      events.length = 0;
      const comments = [];
      await board.halt(fatal);
      comments.push(...one.comments);
      for (const n of [1, 2]) {
        const mine = events.filter((e) => e.startsWith(`${n}:`));
        assert.deepEqual(mine, [`${n}:agent:needs-human`, `${n}:comment`]);
      }
      assert.equal(comments.length, 2);
      for (const c of comments) assert.match(c, /The factory hit an error: the clone's git config at x was changed: credential\.helper/);
      assert.ok([...runs.values()].every((r) => r.handle.parked()));
      const said = events.length;
      await board.halt(fatal);
      assert.equal(events.length, said, 'a second call says nothing more');
      h1.finish(); h2.finish();
      await Promise.all([d1, d2]);
    });

    test('a run between sessions, with no stopper, is parked too', async () => {
      const { runs, events, all: [d], board } = sharing(1);
      let inSetup, endSetup;
      const reached = new Promise((r) => { inSetup = r; });
      d.deps.runSetup = () => new Promise((resolve) => { endSetup = resolve; inSetup(); });
      const done = runItem(issue, 'implement', d.deps, 4201);
      await reached;
      assert.equal(board.stop(1), false);
      const { handle, ...run } = runs.get(1);
      assert.deepEqual({ ...run, parked: handle.parked() }, { target: 1, stage: 'implement', parked: false });
      await board.halt(fatal);
      assert.deepEqual(events, ['1:agent:in-progress', '1:agent:needs-human', '1:comment']);
      assert.match(d.comments[0], /The factory hit an error: .*credential\.helper/);
      endSetup({ ok: false, failed: 'npm ci', output: 'killed' });
      await done;
    });

    test('a run parked by halt says nothing more when its stage then fails; in-progress still goes', async () => {
      const { runs, events, all: [d], board } = sharing(1);
      const h = held();
      d.deps.runAgent = h.runAgent;
      const done = runItem(issue, 'implement', d.deps, 4201);
      const a = await h.started;
      await board.halt(fatal);
      assert.equal(a.signal.aborted, true);
      h.finish({ ok: false, output: null, reason: 'stopped', sessionId: null, stopped: true });
      const r = await done;
      assert.equal(r.outcome, 'parked');
      assert.deepEqual(events, ['1:agent:in-progress', '1:agent:needs-human', '1:comment', '1:-agent:in-progress']);
      assert.equal(d.comments.length, 1);
      assert.equal(runs.size, 0, 'the run is no longer recorded once it ended');
    });

    // Parked while its push is under way, too late to stop it: the run still opens its pull request.
    const parkedInPush = (d) => {
      const push = d.deps.ws.push;
      d.deps.ws.push = async (...a) => { await d.deps.board.halt(fatal); return push(...a); };
    };

    for (const [stage, item, agent] of /** @type {const} */ ([['implement', issue, [gate(90), work(), review()]], ['review', pr(), [work()]]]))
      test(`${stage}: a run parked during its checks pushes nothing and opens no pull request`, async () => {
        const { events, all: [d] } = sharing(1, { agent: [...agent] });
        const checks = d.deps.runChecks;
        d.deps.runChecks = async (...a) => { await d.deps.board.halt(fatal); return checks(...a); };
        const r = await runItem(item, stage, d.deps, 4201);
        assert.equal(d.checksRan, true);
        assert.equal(r.outcome, 'parked');
        assert.deepEqual(d.pushed, []);
        assert.deepEqual(d.opened, []);
        const n = item.number;
        assert.deepEqual(events, [`${n}:agent:in-progress`, `${n}:agent:needs-human`, `${n}:comment`, `${n}:-agent:in-progress`]);
        assert.match(d.comments[0], /The factory hit an error: .*credential\.helper/);
      });

    test('an implement run parked during its push keeps its pull request but is not marked done', async () => {
      const { events, all: [d] } = sharing(1, { agent: [gate(90), work(), review()] });
      d.deps.cfg = { ...d.deps.cfg, autoMerge: true };
      d.deps.gh.autoMerge = async () => { throw new Error('no auto-merge for a parked run'); };
      d.deps.gh.pullRequestSize = async () => { throw new Error('no auto-merge for a parked run'); };
      parkedInPush(d);
      const r = await runItem(issue, 'implement', d.deps, 4201);
      assert.equal(r.outcome, 'done');
      assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50\n/);
      assert.deepEqual(d.pushed, ['factory/issue-1']);
      assert.deepEqual(events, ['1:agent:in-progress', '1:agent:needs-human', '1:comment', '1:comment', '1:-agent:implement', '1:-agent:in-progress']);
      assert.match(d.comments[0], /The factory hit an error/);
      assert.match(d.comments[1], /Pull request: https:\/\/github\.com\/x\/y\/pull\/50/);
    });

    test('an implement draft parked during its push is done with its link, drops its trigger and says nothing more', async () => {
      const concern = ok({ verdict: 'clean', findings: [], test_concerns: ['the undo test checks nothing'] });
      const { events, all: [d] } = sharing(1, { agent: [gate(90), work(), concern] });
      parkedInPush(d);
      const r = await runItem(issue, 'implement', d.deps, 4201);
      assert.equal(r.outcome, 'done');
      assert.match(r.detail, /^https:\/\/github\.com\/x\/y\/pull\/50\ndraft: /);
      assert.equal(d.opened[0].draft, true);
      assert.deepEqual(events, ['1:agent:in-progress', '1:agent:needs-human', '1:comment', '1:comment', '1:-agent:implement', '1:-agent:in-progress']);
      assert.match(d.comments[1], /Pull request: /);
    });

    test('a rework parked during its push pushes but keeps its trigger', async () => {
      const { events, all: [d] } = sharing(1, { agent: [work()] });
      parkedInPush(d);
      const r = await runItem(pr(), 'review', d.deps, 4201);
      assert.equal(r.outcome, 'done');
      assert.deepEqual(d.pushed, ['factory/issue-1']);
      assert.ok(!events.includes('4:-agent:review'), events.join(', '));
      assert.equal(events.filter((e) => e === '4:agent:needs-human').length, 1);
      assert.equal(events.at(-1), '4:-agent:in-progress');
    });

    test('a park whose needs-human label failed names in-progress, and the run keeps in-progress on', async () => {
      const { events, all: [d] } = sharing(1);
      d.deps.gh.addLabel = async (c, num, l) => {
        if (l === 'agent:needs-human') throw new Error('HTTP 502');
        events.push(`${num}:${l}`);
      };
      const logs = [];
      d.deps.log = (m) => logs.push(m);
      const h = held();
      d.deps.runAgent = h.runAgent;
      const done = runItem(issue, 'implement', d.deps, 4201);
      const a = await h.started;
      await d.deps.board.halt(fatal);
      assert.equal(d.comments.length, 1);
      assert.match(d.comments[0], /agent:in-progress/);
      assert.doesNotMatch(d.comments[0], /agent:needs-human/);
      assert.equal(a.signal.aborted, true);
      h.finish({ ok: false, output: null, reason: 'stopped', sessionId: null, stopped: true });
      assert.equal((await done).outcome, 'parked');
      assert.deepEqual(events, ['1:agent:in-progress', '1:comment'], 'in-progress stays on in place of needs-human');
      assert.equal(d.comments.length, 1);
      assert.ok(logs.includes('#1 could not record the park on GitHub: HTTP 502'));
    });
  });
});

// Check runs take turns across the factory's runs: each one goes through deps.checkSlots.
describe('check runs take turns', () => {
  // A checkSlots that is always full: it says so, then runs the check, noting what ran inside.
  const full = (d) => {
    d.inSlot = [];
    d.deps.checkSlots = async (fn, onWait) => { onWait(); d.inSlot.push('start'); const r = await fn(); d.inSlot.push('end'); return r; };
    d.lines = []; d.deps.log = (l) => d.lines.push(l);
    return d;
  };

  test('the checks run in a slot, and a wait for one is logged', async () => {
    const d = full(fakes({ agent: [gate(90), work(), review()] }));
    d.deps.cfg = { ...d.deps.cfg, maxParallelChecks: 1 };
    const runChecks = d.deps.runChecks;
    d.deps.runChecks = async (...a) => { d.inSlot.push('checks'); return runChecks(...a); };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.inSlot, ['start', 'checks', 'end']);
    assert.ok(d.lines.includes('#1 waits for a free check slot (1 at a time)'), d.lines.join('\n'));
  });

  test('the test files run on the base in a slot of their own', async () => {
    const d = full(fakes({ agent: [gate(90), work(), review()] }));
    d.deps.cfg = { ...d.deps.cfg, testFiles: [['node', ['--test', '{files}']]] };
    d.deps.ws.testsOnBase = async (dir, sha, testDirs, run) => run(['test/undo.test.js']);
    d.deps.runTestFiles = async () => { d.inSlot.push('testFiles'); return { passed: [], timedOut: null }; };
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.inSlot, ['start', 'end', 'start', 'testFiles', 'end']);
  });

  test('a failed check run frees its slot and parks', async () => {
    const d = full(fakes({ agent: [gate(90), work(), review()], checks: { ok: false, failed: 'npm test', output: 'boom' } }));
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'parked');
    assert.deepEqual(d.inSlot, ['start', 'end']);
  });
});

// A session that failed at the Claude plan's usage limit stops the run without a park: the loop waits and runs it again.
describe('usage limit', () => {
  const RESET = 1796223600; // seconds, as the CLI writes it
  const limitEvent = (status, rateLimitType = 'five_hour') => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status, resetsAt: RESET, rateLimitType } });
  const failed = (text) => JSON.stringify({ type: 'result', is_error: true, result: text });
  // fakes() whose sessions write a log as runAgent does: each entry is { r, stream } (stream: lines of claude's output).
  function limited(sessions, o = {}) {
    const d = fakes(o), root = tempDir('stages-limit-'), logs = [];
    d.deps.ws.paths = (n) => fakeWorkspace({}, root).paths(n);
    d.deps.log = (m) => logs.push(m);
    d.deps.runAgent = async (a) => {
      d.agentCalls.push(a);
      const s = sessions.shift();
      if (!s) throw new Error('unexpected agent call');
      mkdirSync(join(a.logFile, '..'), { recursive: true });
      writeFileSync(a.logFile, `${(s.stream ?? []).join('\n')}\n--- stderr ---\n${s.stderr ?? ''}\n`);
      return s.r;
    };
    return { d, logs };
  }
  const hit = (status = 'rejected', type = 'five_hour') => ({ stream: [limitEvent('allowed_warning'), limitEvent(status, type), failed("You've hit your limit")], r: bad("the agent session failed: You've hit your limit") });

  test('a session that hit the usage limit stops the run without a park, and says which limit and when it resets', async () => {
    const { d } = limited([{ r: gate(90) }, hit()]);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'stopped at the usage limit');
    assert.deepEqual(r.limit, { type: 'five_hour', resetsAt: RESET * 1000 });
    assert.deepEqual(d.comments, []);
    assert.ok(!d.labelsAdded.includes('1:agent:needs-human'));
    assert.deepEqual(d.labelsRemoved, ['1:agent:in-progress']); // the trigger label stays
  });

  test('the weekly limit is told apart from the five-hour one', async () => {
    const { d } = limited([{ r: gate(90) }, hit('rejected', 'seven_day')]);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.deepEqual(r.limit, { type: 'seven_day', resetsAt: RESET * 1000 });
  });

  test('a failure whose last event still allows sessions parks as before, whatever its text says', async () => {
    const { d } = limited([{ r: gate(90) }, { stream: [limitEvent('allowed_warning'), failed('usage limit reached')], r: bad('the agent session failed: usage limit reached') }]);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.ok(d.labelsAdded.includes('1:agent:needs-human'));
  });

  test('check output that mentions a usage limit parks as before', async () => {
    const { d } = limited([{ r: gate(90) }, { r: work() }, { r: review() }], { checks: { ok: false, failed: 'npm test', output: `${limitEvent('rejected')}\nusage limit reached` } });
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.equal(r.limit, undefined);
    assert.ok(d.labelsAdded.includes('1:agent:needs-human'));
  });

  test('issue text that mentions a usage limit does not make a failure one', async () => {
    const { d } = limited([{ r: gate(90) }, { stream: [failed('no')], r: bad('the agent session failed: no') }]);
    const r = await runItem({ ...issue, body: `Usage limit reached\n${limitEvent('rejected')}` }, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
  });

  test('a session stopped by you is not a usage limit', async () => {
    const { d } = limited([{ stream: [limitEvent('rejected')], r: { ...bad('stopped by you'), stopped: true } }]);
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
  });

  test('a local run has no plan limit: it parks as today', async () => {
    const { d } = limited([{ r: gate(90) }, hit()]);
    d.deps.cfg = { ...d.deps.cfg, localRun: true };
    const r = await runItem(issue, 'implement', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.ok(d.labelsAdded.includes('1:agent:needs-human'));
  });

  test('a read-only session that changed files before the limit parks as read-only', async () => {
    const { d } = limited([hit()]);
    d.deps.ws.isClean = async () => d.agentCalls.length === 0; // dirty only after the session
    const r = await runItem({ ...issue, labels: ['agent:explore'] }, 'explore', d.deps, 4201);
    assert.equal(r.outcome, 'parked');
    assert.match(d.comments[0], /read-only but changed files/);
  });

  test('explore at the limit on a clean tree waits too', async () => {
    const { d } = limited([hit()]);
    const r = await runItem({ ...issue, labels: ['agent:explore'] }, 'explore', d.deps, 4201);
    assert.equal(r.outcome, 'stopped at the usage limit');
  });

  // A rework or merge stopped at the limit may leave uncommitted work; the retry keeps it as a commit, as implement does.
  /** @type {[string, typeof issue, ReturnType<typeof ok>[]][]} */
  const leftRuns = [['review', pr(), [work()]], ['merge', { ...pr(), labels: ['agent:merge'] }, []]];
  for (const [stage, item, sessions] of leftRuns) {
    test(`a ${stage} run keeps work a stopped run left as a commit, judges it and pushes it`, async () => {
      let dirty = true;
      const order = [];
      const { d, logs } = limited(sessions.map((r) => ({ r })));
      d.deps.ws.isClean = async () => !dirty;
      d.deps.ws.keepLeftovers = async () => { order.push('keep'); dirty = false; return 'f00dfeed'.repeat(5); };
      const heads = ['abc0', 'f00d', 'f00d', 'abc1', 'abc1'];
      d.deps.ws.headInfo = async () => ({ sha: heads.length > 1 ? heads.shift() : heads[0] });
      d.deps.ws.preparePush = async () => (dirty ? { refused: 'uncommitted', branch: 'factory/issue-1' } : { sha: 'abc1', reattached: false });
      const views = [];
      d.deps.ws.againstBase = async () => fakeView({ changes: async (since) => { views.push(since ?? null); return [{ status: 'M', path: 'src/state.js' }]; } });
      const r = await runItem(item, stage, d.deps, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.deepEqual(order, ['keep']);
      assert.ok(logs.includes('#1 kept uncommitted work from a stopped run as f00dfee'));
      assert.deepEqual(d.pushed, ['factory/issue-1']);
      if (stage === 'review') {
        assert.match(d.agentCalls[0].prompt, /Commit f00dfee is unfinished work from a stopped run/);
        assert.ok(views.includes('abc0'), `the rework is judged from before the kept commit: ${views}`);
      }
    });
  }

  // A rework session that committed and then hit the limit leaves its commits local, not pushed.
  // The retry judges and pushes from what GitHub has (the pull request's head), not from the local HEAD.
  for (const [retry, after] of [['changes nothing more', 'c1'], ['commits again', 'c2']]) {
    test(`a rework retried after the limit that ${retry} judges and pushes the commits made before it`, async () => {
      const { d } = limited([hit(), { r: work() }]);
      let head = 'p0';
      const runAgent = d.deps.runAgent, heads = ['c1', after]; // the local HEAD after each session
      d.deps.runAgent = async (a) => { const r = await runAgent(a); head = heads.shift(); return r; };
      d.deps.ws.headInfo = async () => ({ sha: head });
      d.deps.ws.preparePush = async () => ({ sha: head, reattached: false });
      const views = [];
      d.deps.ws.againstBase = async () => fakeView({ changes: async (since) => { views.push(since ?? null); return [{ status: 'M', path: 'src/state.js' }]; } });
      const item = { ...pr(), headSha: 'p0' };
      assert.equal((await runItem(item, 'review', d.deps, 4201)).outcome, 'stopped at the usage limit');
      assert.deepEqual(d.pushed, []);
      const r = await runItem(item, 'review', d.deps, 4201);
      assert.equal(r.outcome, 'done', r.detail);
      assert.deepEqual(d.pushed, ['factory/issue-1']);
      assert.equal(d.pushedSha, after);
      assert.ok(views.includes('p0') && !views.includes('c1'), `judged from the pushed head: ${views}`);
      assert.ok(!d.labelsAdded.includes('4:agent:needs-human'));
    });
  }
});

// Between sessions the factory says what it does, for the footer: "#n factory step: …" lines.
describe('factory steps', () => {
  const steps = (lines) => lines.filter((l) => / factory step: /.test(l)).map((l) => l.replace(/^#\d+ factory step: /, ''));

  test('an implement run sends a step for setup, the brakes, the checks and the push, in that order', async () => {
    const d = fakes({ agent: [gate(90), work(), review()] }), lines = [];
    d.deps.log = (l) => lines.push(l);
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(steps(lines), ['setup', 'brakes', 'checks', 'push', 'pull request']);
    assert.ok(lines.indexOf('#1 factory step: setup') < lines.indexOf('#1 gate session started'));
    assert.ok(lines.indexOf('#1 review session started') < lines.indexOf('#1 factory step: brakes'));
  });

  test('a wait for a check slot, held-out checks, tests on the base and auto-merge each get a step', async () => {
    const d = fakes({ agent: [gate(90), work(), review()] }), lines = [];
    d.deps.log = (l) => lines.push(l);
    d.deps.cfg = { ...d.deps.cfg, autoMerge: true, heldOutDir: '/held-out/web-app', heldOutChecks: [['node', ['--test', '{heldOut}/']]], testFiles: [['node', ['--test', '{files}']]] };
    d.deps.checkSlots = async (fn, onWait) => { onWait(); return fn(); };
    d.deps.ws.testsOnBase = async (dir, sha, testDirs, run) => run(['test/undo.test.js']);
    d.deps.runTestFiles = async () => ({ passed: [], timedOut: null });
    d.deps.gh.pullRequestSize = async () => ({ additions: 1, deletions: 1 });
    d.deps.gh.autoMerge = async () => {};
    assert.equal((await runItem(issue, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(steps(lines), ['setup', 'brakes', 'waiting for a check slot', 'checks and held-out checks',
      'waiting for a check slot', 'tests on the base', 'push', 'pull request', 'auto-merge']);
  });

  test('a review run sends a step for the checks and the push', async () => {
    const d = fakes({ agent: [work()] }), lines = [];
    d.deps.log = (l) => lines.push(l);
    assert.equal((await runItem(pr(), 'review', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(steps(lines), ['setup', 'brakes', 'checks', 'push']);
  });
});

// The review answers folded into one outcome: what auto-merge judges, the findings left after a fix, the test concerns.
describe('reviewOutcome', () => {
  const clean = (concerns = []) => ({ verdict: 'clean', findings: [], test_concerns: concerns });
  const findings = (list, concerns = []) => ({ verdict: 'findings', findings: list, test_concerns: concerns });

  test('clean first time', () => {
    assert.deepEqual(reviewOutcome({ first: clean() }), { reviewed: 'clean', findingsAfterFix: [], concerns: [] });
  });

  test('findings, then clean', () => {
    assert.deepEqual(reviewOutcome({ first: findings(['a']), afterFix: clean() }),
      { reviewed: 'clean after fix', findingsAfterFix: [], concerns: [] });
  });

  test('findings, then findings', () => {
    assert.deepEqual(reviewOutcome({ first: findings(['a']), afterFix: findings(['b']) }),
      { reviewed: 'findings after fix', findingsAfterFix: ['b'], concerns: [] });
  });

  test('findings that started no fix leave nothing to auto-merge on', () => {
    assert.deepEqual(reviewOutcome({ first: findings([]) }), { reviewed: null, findingsAfterFix: [], concerns: [] });
  });

  test('clean, then a check fix whose review finds something', () => {
    assert.deepEqual(reviewOutcome({ first: clean(), afterCheckFix: findings(['c']) }),
      { reviewed: 'findings after fix', findingsAfterFix: ['c'], concerns: [] });
  });

  test('clean, then a check fix whose review is clean', () => {
    assert.deepEqual(reviewOutcome({ first: clean(), afterCheckFix: clean() }),
      { reviewed: 'clean after fix', findingsAfterFix: [], concerns: [] });
  });

  test('findings after the fix and after the check fix are listed once', () => {
    assert.deepEqual(reviewOutcome({ first: findings(['a']), afterFix: findings(['b']), afterCheckFix: findings(['b', 'c']) }),
      { reviewed: 'findings after fix', findingsAfterFix: ['b', 'c'], concerns: [] });
  });

  test('a clean check-fix review keeps findings after fix', () => {
    assert.equal(reviewOutcome({ first: findings(['a']), afterFix: findings(['b']), afterCheckFix: clean() }).reviewed, 'findings after fix');
  });

  test('test concerns from more than one review are listed once', () => {
    const out = reviewOutcome({ first: findings(['a'], ['x']), afterFix: clean(['x', 'y']), afterCheckFix: clean(['y', 'z']) });
    assert.deepEqual(out.concerns, ['x', 'y', 'z']);
  });

  test('agent text is made safe', () => {
    const out = reviewOutcome({ first: findings(['a'], ['@someone']), afterFix: findings(['@other']) });
    assert.deepEqual(out.concerns, [agentText('@someone')]);
    assert.deepEqual(out.findingsAfterFix, [agentText('@other')]);
    assert.notEqual(out.concerns[0], '@someone');
  });
});

// Images embedded in the issue are saved under the issue's log folder before the first session,
// and the prompt names the saved file in place of the link (lib/images.mjs).
describe('embedded images', () => {
  const IMG = 'https://github.com/user-attachments/assets/1111-aaaa';
  const OTHER = 'https://github.com/user-attachments/assets/2222-bbbb';
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
  const withImage = { ...issue, body: `Undo fails:\n\n<img alt="Screenshot" src="${IMG}" />` };
  const setUp = (root, download) => {
    const d = fakes({ agent: [gate(90), work(), review()] });
    d.deps.ws = { ...d.deps.ws, paths: fakeWorkspace({}, root).paths };
    d.asked = [];
    d.deps.downloadImage = async (link) => { d.asked.push(link); return download(link); };
    return d;
  };

  test("an issue with an embedded image: the agent's prompt names a file that exists", async () => {
    const root = tempDir('stages-images-');
    const d = setUp(root, async () => PNG);
    assert.equal((await runItem(withImage, 'implement', d.deps, 4201)).outcome, 'done');
    const file = join(root, 'logs', 'issue-1', 'images', 'image-1.png');
    assert.deepEqual(readFileSync(file), PNG);
    for (const c of d.agentCalls) {
      assert.ok(c.prompt.includes(`src="${file}"`), c.session);
      assert.ok(!c.prompt.includes(IMG), c.session);
    }
    assert.deepEqual(d.asked, [IMG]); // once per run, not once per session
  });

  test("an issue with a saved image: every session may Read that issue's images folder, nothing more", async () => {
    const root = tempDir('stages-images-');
    const d = setUp(root, async () => PNG);
    assert.equal((await runItem(withImage, 'implement', d.deps, 4201)).outcome, 'done');
    const folder = join(root, 'logs', 'issue-1', 'images');
    for (const c of d.agentCalls) {
      // In the Linux rule form, the folder as it is; agent.test.mjs checks how Windows writes it.
      const allow = agentSettings(c.cwd, c.cfg, 'linux').permissions.allow;
      assert.ok(allow.includes(`Read(/${folder}/**)`), c.session);
      assert.ok(!allow.some((r) => r.includes(join(root, 'logs')) && r !== `Read(/${folder}/**)`), c.session);
    }
  });

  test('without a saved image the sessions get no images folder', async () => {
    const d = fakes({ agent: [gate(90), work(), review()] });
    assert.equal((await runItem(withImage, 'implement', d.deps, 4201)).outcome, 'done');
    for (const c of d.agentCalls) assert.equal(c.cfg.imagesDir, undefined, c.session);
  });

  test("a link in the owner's comment is saved; one in another author's comment is ignored", async () => {
    const root = tempDir('stages-images-');
    const d = setUp(root, async () => PNG);
    const item = { ...issue, comments: [
      { author: 'mallory', body: `![x](${OTHER})`, at: T },
      { author: 'dennis-brutski', body: `Also: ![y](${IMG})`, at: T2 },
    ] };
    assert.equal((await runItem(item, 'implement', d.deps, 4201)).outcome, 'done');
    assert.deepEqual(d.asked, [IMG]);
  });

  test('a download that fails leaves the link with a note and never stops the run', async () => {
    const root = tempDir('stages-images-');
    const d = setUp(root, async () => { throw new Error('HTTP 404'); });
    assert.equal((await runItem(withImage, 'implement', d.deps, 4201)).outcome, 'done');
    assert.ok(d.agentCalls[0].prompt.includes(`${IMG} (image not loaded: HTTP 404)`));
  });

  test('without a download function the prompt keeps the link', async () => {
    const d = fakes({ agent: [gate(90), work(), review()] });
    assert.equal((await runItem(withImage, 'implement', d.deps, 4201)).outcome, 'done');
    assert.ok(d.agentCalls[0].prompt.includes(`src="${IMG}"`));
  });
});

test('the run log names the way setup takes each private source, the page\'s choice marked (ADR 0013)', async () => {
  const d = fakes({ agent: [gate(40)] }), logs = [];
  d.deps.log = (m) => logs.push(m);
  const A = 'https://github.com/o/lib-a', B = 'https://github.com/o/lib-b';
  d.deps.cfg = { ...d.deps.cfg, privateSources: [{ url: A, via: 'mirror' }, { url: B, via: 'mirror' }], privateSourceWays: { [B]: 'token' } };
  await runItem(issue, 'implement', d.deps, 4201);
  assert.deepEqual(logs.filter((m) => m.includes('setup takes')), [`#1 setup takes ${A} by mirror`, `#1 setup takes ${B} by token (chosen on the cockpit page)`]);
});

test("with a bot, the last stop is the bot's, not the owner's", () => {
  const stop = stopped('implement', 'The agent produced no changes.', 'agent:needs-human');
  const cfg = { ...config, bot: 'dennis-factory' };
  const said = (author) => ({ author, body: stop, at: '2026-11-02T10:00:00Z' });
  assert.equal(lastStopReason({ comments: [said('dennis-factory')] }, cfg), stop);
  assert.equal(lastStopReason({ comments: [said(config.owner)] }, cfg), '');
});
