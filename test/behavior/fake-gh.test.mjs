// The fake gh, checked against the real adapter in lib/github.mjs.
import { test, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../config.mjs';
import { run } from '../../lib/exec.mjs';
import * as gh from '../../lib/github.mjs';
import { tempDir } from '../fakes/tmp.mjs';
import { pathWith } from '../fakes/path.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), 'fakes', 'bin');
const cfg = { ...config, repo: 'dennis-brutski/demo', baseBranch: 'master' };
const T = '2026-11-01T10:00:00Z';

describe('gh commands', () => {
  let stateFile;
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const write = (s) => writeFileSync(stateFile, JSON.stringify(s));

  beforeEach(() => {
    // Never fall through to the real gh: these tests would then talk to GitHub.
    if (!existsSync(join(BIN, 'gh'))) throw new Error(`fake gh missing at ${BIN}/gh`);
    stateFile = join(tempDir('fake-gh-'), 'state.json');
    write({
      login: 'dennis-brutski', nextNumber: 2, calls: [],
      items: [{ number: 1, kind: 'issue', title: 'Fix a', body: 'Do it.', author: 'dennis-brutski', state: 'OPEN',
        labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }], comments: [] }],
    });
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('listCandidates sees a labelled open issue and its label event', async () => {
    const items = await gh.listCandidates(cfg);
    assert.equal(items.length, 1);
    assert.equal(items[0].number, 1);
    assert.equal(items[0].labelEvents[0].actor, 'dennis-brutski');
  });
  test('a repo under `repos` has its own items, numbers and labels; every other repo keeps the top ones', async () => {
    const s = state(), other = { ...cfg, repo: 'dennis-brutski/other' };
    s.repos = { [other.repo]: { nextNumber: 2, repoLabels: [], items: [{ ...s.items[0], title: 'Fix b' }] } };
    write(s);
    assert.deepEqual([(await gh.listCandidates(cfg))[0].title, (await gh.listCandidates(other))[0].title], ['Fix a', 'Fix b']);
    await gh.comment(other, 1, 'hello');
    await gh.createLabel(other, 'backlog');
    assert.deepEqual([await gh.listLabels(cfg), await gh.listLabels(other)], [[], ['backlog']]);
    const pr = await gh.openPullRequest(other, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    assert.equal(pr.number, 2);
    const after = state();
    assert.deepEqual([after.items.length, after.items[0].comments.length, after.nextNumber], [1, 0, 2]);
    assert.deepEqual([after.repos[other.repo].items.length, after.repos[other.repo].items[0].comments.length, after.repos[other.repo].nextNumber], [2, 1, 3]);
    assert.ok(after.calls.length > 0 && !('calls' in after.repos[other.repo]), 'the calls stay in one list');
  });
  test('listCandidates returns the blocked-by links', async () => {
    const s = state();
    s.items[0].blockedBy = [2];
    s.items.push({ number: 2, kind: 'issue', title: 'First', body: '', author: 'dennis-brutski', state: 'OPEN', labels: [], labelEvents: [], comments: [] });
    write(s);
    const [item] = await gh.listCandidates(cfg);
    assert.deepEqual(item.blockedBy, [{ number: 2, repo: cfg.repo, open: true }]);
  });
  test('listCandidates gives an issue its priority and effort', async () => {
    const s = state(); s.items[0].fields = { Priority: 'High', Effort: 'Low' }; write(s);
    const [item] = await gh.listCandidates(cfg);
    assert.deepEqual([item.priority, item.effort], ['High', 'Low']);
  });
  test('listCandidates gives an issue the logins it is assigned to', async () => {
    const s = state(); s.items[0].assignees = ['dennis-factory', 'tim-factory']; write(s);
    const [item] = await gh.listCandidates(cfg);
    assert.deepEqual(item.assignees, ['dennis-factory', 'tim-factory']);
  });
  test('listOpenIssues lists every open issue, labelled or not', async () => {
    const s = state();
    const plain = { kind: 'issue', body: '', author: 'dennis-brutski', labels: [], labelEvents: [], comments: [] };
    s.items.push({ ...plain, number: 2, title: 'Plain', state: 'OPEN', subIssues: { total: 2, completed: 1 }, pullRequests: [{ number: 9, state: 'OPEN' }] },
      { ...plain, number: 3, title: 'Closed', state: 'CLOSED' });
    write(s);
    const issues = await gh.listOpenIssues(cfg);
    assert.deepEqual(issues.map((i) => i.number), [1, 2]);
    assert.deepEqual(issues[0].labels, ['agent:implement']);
    assert.deepEqual(issues[1], { number: 2, title: 'Plain', url: `https://github.com/${cfg.repo}/issues/2`, body: '', labels: [], blockedBy: [],
      subIssues: { total: 2, completed: 1 }, pullRequests: [{ number: 9, open: true }], priority: null, effort: null, assignees: [] });
  });
  test('listOpenIssues gives an issue the logins it is assigned to', async () => {
    const s = state(); s.items[0].assignees = ['dennis-factory', 'tim-factory']; write(s);
    const [issue] = await gh.listOpenIssues(cfg);
    assert.deepEqual(issue.assignees, ['dennis-factory', 'tim-factory']);
  });
  test('listOpenIssues returns the Priority and Effort the issue has', async () => {
    const s = state();
    s.items[0].fields = { Priority: 'Urgent', Effort: 'Medium' };
    s.items.push({ number: 2, kind: 'issue', title: 'Half', body: '', author: 'dennis-brutski', state: 'OPEN', labels: [], labelEvents: [], comments: [],
      fields: { Effort: 'Low' } });
    write(s);
    const issues = await gh.listOpenIssues(cfg);
    assert.deepEqual(issues.map((i) => [i.number, i.priority, i.effort]), [[1, 'Urgent', 'Medium'], [2, null, 'Low']]);
  });
  test('addLabel, removeLabel and comment change the state', async () => {
    await gh.addLabel(cfg, 1, 'agent:in-progress');
    assert.ok(state().items[0].labels.includes('agent:in-progress'));
    await gh.removeLabel(cfg, 1, 'agent:in-progress');
    assert.ok(!state().items[0].labels.includes('agent:in-progress'));
    await gh.comment(cfg, 1, 'hello');
    assert.deepEqual(state().items[0].comments.map((c) => [c.author, c.body]), [['dennis-brutski', 'hello']]);
  });
  test('removeLabel of a missing label is not an error', async () => {
    await gh.removeLabel(cfg, 1, 'agent:done');
  });
  test('removeLabel that gh refuses throws with gh\'s message', async () => {
    const s = state(); s.removeLabelError = 'gh: Resource not accessible by integration (HTTP 403)'; write(s);
    await assert.rejects(gh.removeLabel(cfg, 1, 'agent:implement'),
      { message: 'removing label agent:implement from #1 failed: gh: Resource not accessible by integration (HTTP 403)' });
    assert.deepEqual(state().items[0].labels, ['agent:implement']);
  });
  test('isFinished is true for a closed issue, without looking for pull requests', async () => {
    const s = state(); s.items[0].state = 'CLOSED'; write(s);
    assert.equal(await gh.isFinished(cfg, 1), true);
    assert.deepEqual(state().calls, [['api', 'repos/dennis-brutski/demo/issues/1', '--jq', '.state']]);
  });
  test('createLabel gives a label without a style of its own colour ededed and no description', async () => {
    await gh.createLabel(cfg, 'wontfix');
    assert.deepEqual(state().labelStyles, { wontfix: { color: 'ededed', description: '' } });
  });
  test('openPullRequest, findPullRequest, setDraft and updatePullRequestBody round-trip', async () => {
    const pr = await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: true });
    assert.deepEqual(pr, { number: 2, url: 'https://github.com/dennis-brutski/demo/pull/2' });
    assert.equal((await gh.findPullRequest(cfg, 'factory/issue-1')).isDraft, true);
    await gh.setDraft(cfg, 2, false);
    assert.equal((await gh.findPullRequest(cfg, 'factory/issue-1')).isDraft, false);
    await gh.updatePullRequestBody(cfg, 2, 'new body');
    assert.equal(state().items.find((i) => i.number === 2).body, 'new body');
  });
  test('isFinished is true once the pull request is merged', async () => {
    await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    assert.equal(await gh.isFinished(cfg, 1), false);
    const s = state(); s.items.find((i) => i.number === 2).state = 'MERGED'; write(s);
    assert.equal(await gh.isFinished(cfg, 1), true);
  });
  test('findPullRequest ignores a pull request from a fork on the same branch name', async () => {
    const s = state();
    s.items.push({ number: 2, kind: 'pr', title: 't', body: 'b', author: 'mallory', state: 'OPEN', labels: [], labelEvents: [],
      comments: [], headRefName: 'factory/issue-1', headRepo: 'mallory/demo', isDraft: false });
    s.nextNumber = 3; write(s);
    assert.equal(await gh.findPullRequest(cfg, 'factory/issue-1'), null);
    await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    assert.equal((await gh.findPullRequest(cfg, 'factory/issue-1')).number, 3);
  });
  test('isFinished is not true for a fork\'s closed pull request on the same branch name', async () => {
    const s = state();
    s.items.push({ number: 2, kind: 'pr', title: 't', body: 'b', author: 'mallory', state: 'CLOSED', labels: [], labelEvents: [],
      comments: [], headRefName: 'factory/issue-1', headRepo: 'mallory/demo' });
    s.nextNumber = 3; write(s);
    assert.equal(await gh.isFinished(cfg, 1), false);
  });
  test('openPullRequest and updatePullRequestBody cut an overlong body within GitHub\'s limit, footer kept', async () => {
    const body = `Closes #1\n\n## What changed\n\n${'x'.repeat(70_000)}\n\n## Checks\n\nok\n\n---\n🏭 Built by issue-to-pr-factory abc`;
    const pr = await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body, draft: false });
    const opened = state().items.find((i) => i.number === pr.number).body;
    assert.ok(opened.length <= 65_536, `${opened.length} characters`);
    assert.ok(opened.endsWith('---\n🏭 Built by issue-to-pr-factory abc'));
    await gh.updatePullRequestBody(cfg, pr.number, body);
    const updated = state().items.find((i) => i.number === pr.number).body;
    assert.ok(updated.length <= 65_536, `${updated.length} characters`);
    assert.ok(updated.endsWith('---\n🏭 Built by issue-to-pr-factory abc'));
  });
  test('authenticatedLogin returns the login', async () => {
    assert.equal(await gh.authenticatedLogin(), 'dennis-brutski');
  });
  test('an unsupported command fails loudly', async () => {
    const r = await run('gh', ['repo', 'view']);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /unsupported command/);
  });
  test('a failed command does not leave the state locked', async () => {
    await run('gh', ['repo', 'view']);
    const r = await run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 2000 });
    assert.equal(r.code, 0, r.stderr);
  });
  test('a lock held by a live process makes a call wait until it is removed', async () => {
    const lock = `${stateFile}.lock`;
    writeFileSync(lock, String(process.pid));
    let done = false;
    const call = run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 10_000 }).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(done, false, 'the call must wait for the live holder');
    rmSync(lock);
    const r = await call;
    assert.equal(r.code, 0, r.stderr);
  });
  test('listLabels and createLabel round-trip', async () => {
    assert.deepEqual(await gh.listLabels(cfg), []);
    await gh.createLabel(cfg, 'agent:implement');
    assert.deepEqual(await gh.listLabels(cfg), ['agent:implement']);
  });
  test('listCandidates sees who renamed an issue', async () => {
    const s = state(); s.items[0].renames = [{ actor: 'mallory', at: T }]; write(s);
    assert.deepEqual((await gh.listCandidates(cfg))[0].renames, [{ actor: 'mallory', at: T }]);
  });
  test('createLabel gives each factory label its colour and description', async () => {
    await gh.createLabel({ ...cfg, baseBranch: 'main' }, 'agent:merge');
    await gh.createLabel(cfg, 'agent:needs-human');
    assert.deepEqual(state().labelStyles, {
      'agent:merge': { color: '1d76db', description: 'Factory: merge main into this branch' },
      'agent:needs-human': { color: 'd93f0b', description: 'Factory stopped; see its comment. Remove to retry' },
    });
  });
  test('createLabel gives the backlog label its colour and description', async () => {
    await gh.createLabel(cfg, 'backlog');
    assert.equal(state().labelStyles.backlog.description, 'Keep open, build later');
    assert.notEqual(state().labelStyles.backlog.color, 'ededed');
  });
  test('pullRequestSize reads additions and deletions of a pull request', async () => {
    await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    const s = state(); Object.assign(s.items.find((i) => i.number === 2), { additions: 12, deletions: 3 }); write(s);
    assert.deepEqual(await gh.pullRequestSize(cfg, 2), { additions: 12, deletions: 3 });
    assert.deepEqual(state().calls.at(-1), ['pr', 'view', '2', '--repo', 'dennis-brutski/demo', '--json', 'additions,deletions']);
  });
  test('pullRequestBody reads the current body of a pull request', async () => {
    await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    await gh.updatePullRequestBody(cfg, 2, 'edited\nbody');
    assert.equal(await gh.pullRequestBody(cfg, 2), 'edited\nbody');
    assert.deepEqual(state().calls.at(-1), ['pr', 'view', '2', '--repo', 'dennis-brutski/demo', '--json', 'body']);
  });
  test('autoMerge asks for a squash merge once GitHub allows it', async () => {
    await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    await gh.autoMerge(cfg, 2);
    assert.deepEqual(state().calls.at(-1), ['pr', 'merge', '2', '--repo', 'dennis-brutski/demo', '--squash', '--auto']);
    assert.equal(state().items.find((i) => i.number === 2).autoMerge, 'squash');
  });
  test('autoMerge fails when the repo does not allow auto-merge', async () => {
    await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    const s = state(); s.autoMergeAllowed = false; write(s);
    await assert.rejects(gh.autoMerge(cfg, 2), /Auto merge is not allowed/);
    assert.equal(state().items.find((i) => i.number === 2).autoMerge, undefined);
  });
  test('listPullRequests sees every open pull request, labelled or not, with mergeable', async () => {
    const s = state();
    const pr = (number, o = {}) => ({ number, kind: 'pr', title: 't', body: 'b', author: 'dennis-brutski', state: 'OPEN', labels: [], labelEvents: [],
      comments: [], headRefName: `factory/issue-${number}`, headRepo: 'dennis-brutski/demo', ...o });
    s.items.push(pr(2, { mergeable: 'CONFLICTING' }), pr(3, { labels: ['agent:review'] }), pr(4, { state: 'MERGED', mergeable: 'CONFLICTING' }));
    write(s);
    const items = await gh.listPullRequests(cfg);
    assert.deepEqual(items.map((i) => [i.number, i.kind, i.headRef, i.mergeable]),
      [[2, 'pr', 'factory/issue-2', 'CONFLICTING'], [3, 'pr', 'factory/issue-3', 'MERGEABLE']]);
    assert.equal((await gh.listCandidates(cfg)).find((i) => i.number === 3).mergeable, null);
  });
  test('listCandidates gives a pull request its head commit', async () => {
    const s = state();
    s.items.push({ number: 2, kind: 'pr', title: 't', body: 'b', author: 'dennis-brutski', state: 'OPEN', labels: ['agent:review'], labelEvents: [],
      comments: [], headRefName: 'factory/issue-1', headRepo: 'dennis-brutski/demo', headRefOid: 'c'.repeat(40) });
    write(s);
    assert.equal((await gh.listCandidates(cfg)).find((i) => i.number === 2).headSha, 'c'.repeat(40));
  });
  test('listPullRequests gives each pull request its url, auto-merge and CI result with the failed run', async () => {
    const s = state();
    const pr = (number, o = {}) => ({ number, kind: 'pr', title: 't', body: 'b', author: 'dennis-brutski', state: 'OPEN', labels: [], labelEvents: [],
      comments: [], headRefName: `factory/issue-${number}`, headRepo: 'dennis-brutski/demo', ...o });
    s.items.push(pr(2, { autoMerge: 'squash', ci: { state: 'FAILURE', failedUrl: 'https://github.com/dennis-brutski/demo/actions/runs/7' } }),
      pr(3, { ci: { state: 'PENDING' } }), pr(4));
    write(s);
    const items = await gh.listPullRequests(cfg);
    assert.deepEqual(items.map((i) => [i.number, i.url, i.autoMerge, i.ci]), [
      [2, 'https://github.com/dennis-brutski/demo/pull/2', true, { state: 'FAILURE', failedUrl: 'https://github.com/dennis-brutski/demo/actions/runs/7' }],
      [3, 'https://github.com/dennis-brutski/demo/pull/3', false, { state: 'PENDING', failedUrl: null }],
      [4, 'https://github.com/dennis-brutski/demo/pull/4', false, null],
    ]);
  });
  test('listCandidates says whether auto-merge is on for a labelled pull request', async () => {
    const s = state();
    s.items.push({ number: 2, kind: 'pr', title: 't', body: 'b', author: 'dennis-brutski', state: 'OPEN', labels: ['agent:review'], labelEvents: [],
      comments: [], headRefName: 'factory/issue-2', headRepo: 'dennis-brutski/demo', autoMerge: 'squash' });
    write(s);
    assert.equal((await gh.listCandidates(cfg)).find((i) => i.number === 2).autoMerge, true);
  });
  test('disableAutoMerge turns auto-merge off', async () => {
    await gh.openPullRequest(cfg, { branch: 'factory/issue-1', title: 't', body: 'b', draft: false });
    await gh.autoMerge(cfg, 2);
    await gh.disableAutoMerge(cfg, 2);
    assert.deepEqual(state().calls.at(-1), ['pr', 'merge', '2', '--repo', 'dennis-brutski/demo', '--disable-auto']);
    assert.equal(state().items.find((i) => i.number === 2).autoMerge, undefined);
  });
});

// The fake gh pages GraphQL results like GitHub does; checked against the real adapter.
describe('pages', () => {
  const issue = (number, kind = 'issue') => ({ number, kind, title: `#${number}`, body: '', author: 'dennis-brutski', state: 'OPEN',
    labels: ['agent:implement'], labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }], comments: [],
    ...(kind === 'pr' ? { headRefName: `factory/issue-${number}`, headRepo: 'dennis-brutski/demo' } : {}) });

  beforeEach(() => {
    if (!existsSync(join(BIN, 'gh'))) throw new Error(`fake gh missing at ${BIN}/gh`);
    const stateFile = join(tempDir('fake-gh-'), 'state.json');
    const items = [];
    for (let n = 1; n <= 120; n++) items.push(issue(n));
    for (let n = 121; n <= 175; n++) items.push(issue(n, 'pr'));
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 176, calls: [], items }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('listCandidates pages through more than 50 issues and pull requests', async () => {
    const items = await gh.listCandidates(cfg);
    assert.deepEqual(items.map((i) => i.number), Array.from({ length: 175 }, (_, k) => k + 1));
    assert.equal(items.filter((i) => i.kind === 'pr').length, 55);
  });

  // GitHub charges for the sizes a query asks for: each pull request asked for costs half a point, there or not.
  test('pull requests are asked for 10 at a time, and none is missed', async () => {
    const asked = () => JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8')).calls.map((c) => c.find((a) => a.startsWith('query=')))
      .filter((q) => /pullRequests\(/.test(q)).map((q) => Number(/pullRequests\([^)]*first: (\d+)/.exec(q)[1]));
    assert.equal((await gh.listCandidates(cfg)).filter((i) => i.kind === 'pr').length, 55);
    assert.equal((await gh.listPullRequests(cfg)).length, 55);
    assert.deepEqual(asked(), Array(12).fill(10));
  });

  test('the fake gh returns at most the requested page size, with a cursor', async () => {
    const q = 'query($after: String) { repository(owner: "o", name: "n") { issues(states: OPEN, first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { number } } } }';
    const page = async (after) => {
      const args = ['api', 'graphql', '-f', `query=${q}`, '-f', 'labels[]=agent:implement'];
      if (after) args.push('-f', `after=${after}`);
      const r = await run('gh', args);
      assert.equal(r.code, 0, r.stderr);
      return JSON.parse(r.stdout).data.repository.issues;
    };
    const first = await page(null);
    assert.equal(first.nodes.length, 50);
    assert.equal(first.pageInfo.hasNextPage, true);
    const last = await page((await page(first.pageInfo.endCursor)).pageInfo.endCursor);
    assert.deepEqual(last.nodes.map((n) => n.number), Array.from({ length: 20 }, (_, k) => k + 101));
    assert.equal(last.pageInfo.hasNextPage, false);
  });
});

// The fake gh lists every pull request and issue comment, as the stats need; checked against the real adapter.
describe('all pull requests', () => {
  let stateFile;
  const pr = (number, state, extra = {}) => ({ number, kind: 'pr', title: `#${number}`, body: '', author: 'dennis-brutski', state,
    labels: [], labelEvents: [], comments: [], headRefName: `factory/issue-${number}`, headRepo: 'dennis-brutski/demo', createdAt: T, ...extra });

  beforeEach(() => {
    if (!existsSync(join(BIN, 'gh'))) throw new Error(`fake gh missing at ${BIN}/gh`);
    stateFile = join(tempDir('fake-gh-'), 'state.json');
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 5, calls: [], items: [
      { number: 1, kind: 'issue', title: 'a', body: '', author: 'dennis-brutski', state: 'CLOSED', labels: [], labelEvents: [],
        comments: [{ author: 'dennis-brutski', body: 'first\nline', at: T }, { author: 'mallory', body: 'hi', at: '2026-11-02T10:00:00Z' }] },
      pr(2, 'MERGED', { body: 'Closes #1', mergedAt: '2026-11-02T10:00:00Z', comments: [{ author: 'dennis-brutski', body: 'on the pr', at: T }, { author: 'dennis-brutski', body: 'review note', at: T, path: 'a.js' }] }),
      pr(3, 'CLOSED', { headRepo: 'mallory/demo' }),
      pr(4, 'OPEN', { headRepo: null, body: null }),
    ] }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('listAllPullRequests returns every pull request, open or closed, with its head, outcome, merge time, title and body', async () => {
    assert.deepEqual(await gh.listAllPullRequests(cfg), [
      { number: 2, ref: 'factory/issue-2', repo: 'dennis-brutski/demo', state: 'closed', merged: true, at: T, mergedAt: '2026-11-02T10:00:00Z', title: '#2', body: 'Closes #1', draft: false },
      { number: 3, ref: 'factory/issue-3', repo: 'mallory/demo', state: 'closed', merged: false, at: T, mergedAt: null, title: '#3', body: '', draft: false },
      { number: 4, ref: 'factory/issue-4', repo: null, state: 'open', merged: false, at: T, mergedAt: null, title: '#4', body: null, draft: false },
    ]);
  });

  test('listAllPullRequests with author gives who opened each pull request', async () => {
    const s = JSON.parse(readFileSync(stateFile, 'utf8'));
    s.items.find((i) => i.number === 3).author = 'tim-factory';
    writeFileSync(stateFile, JSON.stringify(s));
    assert.deepEqual((await gh.listAllPullRequests(cfg, { author: true })).map((p) => [p.number, p.author]),
      [[2, 'dennis-brutski'], [3, 'tim-factory'], [4, 'dennis-brutski']]);
  });

  test('listAllPullRequests says which pull requests are drafts', async () => {
    const s = JSON.parse(readFileSync(stateFile, 'utf8'));
    s.items.find((i) => i.number === 4).isDraft = true;
    writeFileSync(stateFile, JSON.stringify(s));
    assert.deepEqual((await gh.listAllPullRequests(cfg)).map((p) => [p.number, p.draft]), [[2, false], [3, false], [4, true]]);
  });

  test('listAllIssueComments returns the comments of every issue and pull request with the number they are on, not review comments', async () => {
    assert.deepEqual(await gh.listAllIssueComments(cfg), [
      { author: 'dennis-brutski', body: 'first\nline', at: T, on: 1 },
      { author: 'mallory', body: 'hi', at: '2026-11-02T10:00:00Z', on: 1 },
      { author: 'dennis-brutski', body: 'on the pr', at: T, on: 2 },
    ]);
  });

  test('the stats calls only read, all pages', async () => {
    const before = JSON.parse(readFileSync(stateFile, 'utf8')).items;
    await gh.listAllPullRequests(cfg);
    await gh.listAllIssueComments(cfg);
    const s = JSON.parse(readFileSync(stateFile, 'utf8'));
    assert.deepEqual(s.items, before);
    assert.ok(s.calls.every((c) => c[0] === 'api' && !c.includes('-X') && c.includes('--paginate')));
  });
});

describe('open issues', () => {
  beforeEach(() => {
    const stateFile = join(tempDir('fake-gh-'), 'state.json');
    const it = (number, kind, state) => ({ number, kind, title: 't', body: '', author: 'dennis-brutski', state, labels: [], labelEvents: [], comments: [] });
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 6, calls: [],
      items: [it(1, 'issue', 'OPEN'), it(2, 'issue', 'CLOSED'), it(3, 'pr', 'OPEN'), it(4, 'issue', 'OPEN'), it(5, 'pr', 'MERGED')] }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('openIssueNumbers returns the open issues, labelled or not, and no pull requests, in one read', async () => {
    assert.deepEqual(await gh.openIssueNumbers(cfg), [1, 4]);
    const { calls } = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.equal(calls.length, 1);
    assert.ok(calls[0][0] === 'api' && !calls[0].includes('-X') && calls[0].includes('--paginate'));
  });
});


// The poll reads recently merged pull requests to say which ones auto-merge merged; checked against the real adapter.
describe('merged pull requests', () => {
  const pr = (number, state, extra = {}) => ({ number, kind: 'pr', title: `#${number}`, body: '', author: 'dennis-brutski', state,
    labels: [], labelEvents: [], comments: [], headRefName: `factory/issue-${number}`, headRepo: 'dennis-brutski/demo', createdAt: T, ...extra });

  beforeEach(() => {
    if (!existsSync(join(BIN, 'gh'))) throw new Error(`fake gh missing at ${BIN}/gh`);
    const stateFile = join(tempDir('fake-gh-'), 'state.json');
    const many = Array.from({ length: 22 }, (_, i) => pr(10 + i, 'MERGED', { mergeCommit: `sha${10 + i}`, mergedAt: T }));
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 40, calls: [], items: [
      pr(2, 'MERGED', { mergeCommit: 'abc1234def', mergedAt: '2026-11-02T10:00:00Z',
        comments: [{ author: 'dennis-brutski', body: 'on the pr', at: T }, { author: 'dennis-brutski', body: 'review note', at: T, path: 'a.js' }] }),
      pr(3, 'MERGED', { headRepo: 'mallory/demo', mergeCommit: 'fff', mergedAt: T }),
      pr(4, 'OPEN'), pr(5, 'CLOSED'), ...many,
    ] }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('listMergedPullRequests returns the 20 newest merged pull requests with head, merge commit, time and comments, in one read', async () => {
    const prs = await gh.listMergedPullRequests(cfg);
    assert.deepEqual(prs.map((p) => p.number), Array.from({ length: 20 }, (_, i) => 31 - i));
    const { calls } = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.equal(calls.length, 1);
    assert.ok(calls[0][0] === 'pr' && calls[0][1] === 'list' && calls[0].includes('merged'));
  });

  test('listMergedPullRequests tells a fork from the repo itself and leaves review comments out', async () => {
    const s = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    s.items = s.items.filter((i) => i.number < 10);
    writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify(s));
    assert.deepEqual(await gh.listMergedPullRequests(cfg), [
      { number: 3, headRef: 'factory/issue-3', cross: true, mergeCommit: 'fff', mergedAt: T, comments: [] },
      { number: 2, headRef: 'factory/issue-2', cross: false, mergeCommit: 'abc1234def', mergedAt: '2026-11-02T10:00:00Z',
        comments: [{ author: 'dennis-brutski', body: 'on the pr', at: T }] },
    ]);
  });
});

// The poll takes agent:needs-human off closed issues and pull requests; checked against the real adapter.
describe('closed items with a label', () => {
  beforeEach(() => {
    const stateFile = join(tempDir('fake-gh-'), 'state.json');
    const it = (number, kind, state, labels) => ({ number, kind, title: 't', body: '', author: 'dennis-brutski', state, labels, labelEvents: [], comments: [] });
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 7, calls: [],
      items: [it(1, 'issue', 'CLOSED', ['agent:needs-human']), it(2, 'issue', 'OPEN', ['agent:needs-human']), it(3, 'pr', 'MERGED', ['agent:needs-human', 'bug']),
        it(4, 'pr', 'CLOSED', ['agent:needs-human']), it(5, 'issue', 'CLOSED', ['bug']), it(6, 'pr', 'OPEN', ['agent:needs-human'])] }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('closedWithLabel returns the closed issues and pull requests with the label, newest first, in one read of the first page', async () => {
    assert.deepEqual(await gh.closedWithLabel(cfg, 'agent:needs-human'), [4, 3, 1]);
    const { calls } = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.deepEqual(calls, [['api', 'repos/dennis-brutski/demo/issues?state=closed&labels=agent%3Aneeds-human&per_page=20', '--jq', '.[].number']]);
  });
  test('closedWithLabel returns an empty list when nothing closed has the label', async () =>
    assert.deepEqual(await gh.closedWithLabel(cfg, 'agent:in-progress'), []));
});

// The history's owner waits: the needs-human label events of every item; checked against the real adapter.
describe('label events', () => {
  beforeEach(() => {
    const stateFile = join(tempDir('fake-gh-'), 'state.json');
    const it = (number, kind, labels, labelEvents) => ({ number, kind, title: 't', body: '', author: 'dennis-brutski', state: 'OPEN', labels, labelEvents, comments: [] });
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 4, calls: [],
      items: [
        it(1, 'issue', ['agent:implement'], [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }]),
        it(2, 'issue', ['agent:needs-human'], [{ label: 'agent:needs-human', actor: 'dennis-brutski', at: '2026-11-01T11:00:00Z' }]),
        it(3, 'pr', [], []),
      ] }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('listLabelEvents returns when needs-human was added and removed on each item, and no other label', async () => {
    await gh.addLabel(cfg, 3, 'agent:needs-human');
    await gh.removeLabel(cfg, 2, 'agent:needs-human');
    await gh.removeLabel(cfg, 1, 'agent:implement');
    const events = await gh.listLabelEvents(cfg);
    assert.deepEqual(events.map((e) => [e.issue, e.event]).sort(), [[2, 'labeled'], [2, 'unlabeled'], [3, 'labeled']]);
    assert.equal(events.find((e) => e.issue === 2 && e.event === 'labeled').at, '2026-11-01T11:00:00Z');
    for (const e of events) assert.ok(!Number.isNaN(Date.parse(e.at)));
  });

  test('listLabelEvents also returns when each item was closed and reopened, with no label', async () => {
    const s = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    s.items[1].stateEvents = [{ event: 'closed', at: '2026-11-02T09:00:00Z' }, { event: 'reopened', at: '2026-11-03T09:00:00Z' }];
    writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify(s));
    const events = await gh.listLabelEvents(cfg);
    assert.deepEqual(events.filter((e) => e.event !== 'labeled'),
      [{ issue: 2, event: 'closed', at: '2026-11-02T09:00:00Z' }, { issue: 2, event: 'reopened', at: '2026-11-03T09:00:00Z' }]);
  });

  test('listLabelEvents only reads, all pages', async () => {
    const before = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8')).items;
    await gh.listLabelEvents(cfg);
    const s = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.deepEqual(s.items, before);
    assert.deepEqual(s.calls.map((c) => c.slice(0, 3)), [['api', '--paginate', 'repos/dennis-brutski/demo/issues/events?per_page=100']]);
  });
});

// The history's titles: every issue's number and title, open or closed; checked against the real adapter.
describe('issue titles', () => {
  beforeEach(() => {
    const stateFile = join(tempDir('fake-gh-'), 'state.json');
    const it = (number, kind, state, title) => ({ number, kind, title, body: '', author: 'dennis-brutski', state, labels: [], labelEvents: [], comments: [] });
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 5, calls: [],
      items: [it(1, 'issue', 'OPEN', 'Fix a'), it(2, 'issue', 'CLOSED', 'Old one'), it(3, 'pr', 'OPEN', 'A pull request'), it(4, 'issue', 'OPEN', 'Fix b')] }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('listIssueTitles returns every issue, open or closed, with its title, and no pull requests', async () => {
    const titles = await gh.listIssueTitles(cfg);
    assert.deepEqual(titles.sort((a, b) => a.number - b.number), [{ number: 1, title: 'Fix a' }, { number: 2, title: 'Old one' }, { number: 4, title: 'Fix b' }]);
  });

  test('listIssueTitles only reads, in one gh call', async () => {
    const before = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8')).items;
    await gh.listIssueTitles(cfg);
    const s = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.deepEqual(s.items, before);
    assert.deepEqual(s.calls, [['issue', 'list', '--repo', 'dennis-brutski/demo', '--state', 'all', '--json', 'number,title', '--limit', '1000']]);
  });
});

// One run's History page: the comments, needs-human events and title of one issue or pull request; checked against the real adapter.
describe("one item's history", () => {
  beforeEach(() => {
    const stateFile = join(tempDir('fake-gh-'), 'state.json');
    const it = (number, kind, title, extra = {}) => ({ number, kind, title, body: '', author: 'dennis-brutski', state: 'OPEN', labels: [], labelEvents: [], comments: [], ...extra });
    writeFileSync(stateFile, JSON.stringify({ login: 'dennis-brutski', nextNumber: 4, calls: [],
      items: [
        it(1, 'issue', 'Fix a', { labels: ['agent:needs-human'],
          labelEvents: [{ label: 'agent:implement', actor: 'dennis-brutski', at: T }, { label: 'agent:needs-human', actor: 'dennis-brutski', at: '2026-11-01T11:00:00Z' }],
          comments: [{ author: 'dennis-brutski', body: 'first\nline', at: T }, { author: 'mallory', body: 'hi', at: '2026-11-02T10:00:00Z' }] }),
        it(2, 'pr', 'A pull request', { headRefName: 'factory/issue-1', headRepo: 'dennis-brutski/demo',
          comments: [{ author: 'dennis-brutski', body: 'on the pr', at: T }, { author: 'dennis-brutski', body: 'review note', at: T, path: 'a.js' }] }),
        it(3, 'issue', 'Other', { comments: [{ author: 'dennis-brutski', body: 'elsewhere', at: T }],
          labelEvents: [{ label: 'agent:needs-human', actor: 'dennis-brutski', at: T }] }),
      ] }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = pathWith(BIN);
  });

  test('listIssueComments returns the comments of one issue or pull request with its number, not review comments', async () => {
    assert.deepEqual(await gh.listIssueComments(cfg, 1), [
      { author: 'dennis-brutski', body: 'first\nline', at: T, on: 1 },
      { author: 'mallory', body: 'hi', at: '2026-11-02T10:00:00Z', on: 1 },
    ]);
    assert.deepEqual(await gh.listIssueComments(cfg, 2), [{ author: 'dennis-brutski', body: 'on the pr', at: T, on: 2 }]);
  });

  test('listIssueLabelEvents returns when needs-human was added and removed on one item, and no other label', async () => {
    await gh.removeLabel(cfg, 1, 'agent:needs-human');
    await gh.addLabel(cfg, 2, 'agent:needs-human');
    const events = await gh.listIssueLabelEvents(cfg, 1);
    assert.deepEqual(events.map((e) => [e.issue, e.event]), [[1, 'labeled'], [1, 'unlabeled']]);
    assert.equal(events[0].at, '2026-11-01T11:00:00Z');
    assert.ok(!Number.isNaN(Date.parse(events[1].at)));
    assert.deepEqual((await gh.listIssueLabelEvents(cfg, 2)).map((e) => [e.issue, e.event]), [[2, 'labeled']]);
  });

  test("issueTitle returns an issue's title, and null for a pull request", async () => {
    assert.equal(await gh.issueTitle(cfg, 1), 'Fix a');
    assert.equal(await gh.issueTitle(cfg, 2), null);
  });

  test('the calls only read, one item each, comments and events all pages', async () => {
    const before = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8')).items;
    await gh.listIssueComments(cfg, 1);
    await gh.listIssueLabelEvents(cfg, 1);
    await gh.issueTitle(cfg, 1);
    const s = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.deepEqual(s.items, before);
    assert.ok(s.calls.every((c) => c[0] === 'api' && !c.includes('-X')));
    assert.deepEqual(s.calls.map((c) => c.find((a) => a.startsWith('repos/'))), [
      'repos/dennis-brutski/demo/issues/1/comments?per_page=100', 'repos/dennis-brutski/demo/issues/1/events?per_page=100', 'repos/dennis-brutski/demo/issues/1']);
    assert.ok(s.calls.slice(0, 2).every((c) => c.includes('--paginate')));
  });

  test('a read of an item GitHub does not have fails', async () => {
    await assert.rejects(gh.listIssueComments(cfg, 9), /404/);
    await assert.rejects(gh.listIssueLabelEvents(cfg, 9), /404/);
    await assert.rejects(gh.issueTitle(cfg, 9), /404/);
  });

  test('pullRequestMerge gives when and by whom a merged pull request was merged, in one read', async () => {
    const s = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    Object.assign(s.items[1], { state: 'MERGED', mergedAt: '2026-11-03T09:00:00Z', mergedBy: 'mallory' });
    writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify(s));
    assert.deepEqual(await gh.pullRequestMerge(cfg, 2), { mergedAt: '2026-11-03T09:00:00Z', mergedBy: 'mallory' });
    const { calls } = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], 'repos/dennis-brutski/demo/pulls/2');
    assert.ok(!calls[0].includes('-X'));
  });

  test('pullRequestMerge gives both null for an open pull request, and fails for one GitHub does not have', async () => {
    assert.deepEqual(await gh.pullRequestMerge(cfg, 2), { mergedAt: null, mergedBy: null });
    await assert.rejects(gh.pullRequestMerge(cfg, 9), /404/);
  });

  test("repoName returns the repo's full name with one read, and fails with 404 when GitHub has no such repo", async () => {
    assert.equal(await gh.repoName(cfg), 'dennis-brutski/demo');
    const s = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
    assert.deepEqual(s.calls, [['api', 'repos/dennis-brutski/demo', '--jq', '.full_name']]);
    writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify({ ...s, repoMissing: true }));
    await assert.rejects(gh.repoName(cfg), (e) => gh.notFound(e));
  });
});

describe('gh as the bot', () => {
  const BOT_DIR = '/home/me/.config/gh/factory';
  let stateFile;
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));

  beforeEach(() => {
    if (!existsSync(join(BIN, 'gh'))) throw new Error(`fake gh missing at ${BIN}/gh`);
    stateFile = join(tempDir('fake-gh-bot-'), 'state.json');
    // The fake answers as bot.login only when gh runs with the bot's folder in GH_CONFIG_DIR.
    writeFileSync(stateFile, JSON.stringify({
      login: 'dennis-brutski', bot: { login: 'dennis-factory', configDir: BOT_DIR }, nextNumber: 2, calls: [],
      items: [{ number: 1, kind: 'issue', title: 'Fix a', body: 'Do it.', author: 'dennis-brutski', state: 'OPEN',
        labels: [], labelEvents: [], comments: [] }],
    }));
    process.env.FAKE_GH_STATE = stateFile;
    if (!process.env.PATH.startsWith(BIN)) process.env.PATH = `${BIN}:${process.env.PATH}`;
  });

  test("asBot runs every gh call in the bot's folder; the module's own calls stay the person's", async () => {
    const bot = gh.asBot(BOT_DIR);
    assert.equal(await bot.authenticatedLogin(), 'dennis-factory');
    assert.equal(await gh.authenticatedLogin(), 'dennis-brutski');
    await bot.comment(cfg, 1, '🏭 hello');
    await bot.addLabel(cfg, 1, 'agent:in-progress');
    await gh.addLabel(cfg, 1, 'agent:implement');
    await bot.removeLabel(cfg, 1, 'agent:in-progress');
    const [item] = state().items;
    assert.deepEqual(item.comments.map((c) => c.author), ['dennis-factory']);
    assert.deepEqual(item.labelEvents.map((e) => [e.label, e.actor]), [['agent:in-progress', 'dennis-factory'], ['agent:implement', 'dennis-brutski']]);
    assert.deepEqual(item.labelRemovals.map((e) => e.actor), ['dennis-factory']);
    assert.equal(state().login, 'dennis-brutski');
  });

  test('asBot without a folder is the person\'s gh, as with one account', async () => {
    assert.equal(await gh.asBot(null).authenticatedLogin(), 'dennis-brutski');
  });
});
