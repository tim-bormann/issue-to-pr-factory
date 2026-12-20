// The cockpit inbox: stopped items, issues ready to approve, and setup approvals. Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from './fixtures/config.mjs';
import { inbox } from '../lib/inbox.mjs';
import { stopped, didNotStart, reasons, approveSetup, rework, gateQuestions, explore } from '../lib/comments.mjs';
import { list, fence } from '../lib/text.mjs';
import { inRoot } from './fakes/root.mjs';

const OWNER = config.owner;
const NEEDS = config.states.needsHuman;
const cfg = { ...config, target: 'web', repo: 'me/web', runDir: inRoot('runs', 'web') };
const at = (h) => `2026-11-01T${String(h).padStart(2, '0')}:00:00Z`;
const says = (body, h, author = OWNER) => ({ author, body, at: at(h) });
const item = (number, comments = [], o = {}) => ({ number, kind: 'issue', title: `Item ${number}`, body: `Body ${number}`,
  labels: [NEEDS], comments, headRef: null, author: OWNER, assignees: [OWNER], ...o });
const one = (candidates) => inbox({ candidates, openIssues: [], cfg }).stopped[0];

const SHA = 'a'.repeat(40);
// The text lib/verify.mjs parks with before setup, as the implement stage posts it.
const beforeSetup = (sha, files) => stopped('implement',
  `The branch changes protected files, so the factory did not run setup with network on it:\n${list(files)}\nReview them in \`/w\`; to go ahead, merge or revert them, then remove the label.`
  + `\n\nOr, once you have read them and they are right, approve setup for the branch as it is now, at ${sha}, with this comment, then remove the label:\n\n${fence(approveSetup(sha))}`,
  NEEDS);

test('a check failed: its label, its stage, no confidence, no draft', () => {
  const stop = stopped('implement', reasons.checkFailed('npm test', 'boom'), NEEDS);
  const s = one([item(7, [says(stop, 3)])]);
  assert.equal(s.number, 7);
  assert.equal(s.stop, stop);
  assert.equal(s.label, 'a check failed');
  assert.equal(s.at, at(3));
  assert.equal(s.stage, 'implement');
  assert.equal(s.confidence, null);
  assert.equal(s.needs, null);
  assert.equal(s.reworks, 0);
  assert.equal(s.draft, false);
  assert.equal(s.worktree, null);
});

test("a stopped entry carries its reason's first paragraph and the whole reason", () => {
  const stop = stopped('implement', reasons.checkFailed('npm test', 'boom'), NEEDS);
  const s = one([item(7, [says(stop, 3)])]);
  const reason = stop.split('\n\n').slice(1);
  assert.equal(s.detail, reason[0]);
  assert.equal(s.more, reason.join('\n\n'));
});

test('a hand-set label says so as its detail, with no more', () => {
  const s = one([item(7)]);
  assert.equal(s.detail, 'The label was set by hand.');
  assert.equal(s.more, null);
});

test('not clear enough: its confidence and what it needs', () => {
  const stop = stopped('gate', reasons.notClear(55, 70, gateQuestions(['Which page?']).text), NEEDS);
  const s = one([item(8, [says(stop, 1)])]);
  assert.equal(s.label, 'not clear enough');
  assert.equal(s.stage, 'gate');
  assert.equal(s.confidence, 55);
  assert.equal(s.needs, 70);
});

test('not clear enough: its blockers, a list item over several lines counted once', () => {
  const stop = stopped('gate', reasons.notClear(85, 70, gateQuestions(['Which page?']).text, '- A\n  more\n- B', '',
    { clarity: 2, size: 3, checkable: 1 }, false, '- C: d'), NEEDS);
  const s = one([item(8, [says(stop, 1)])]);
  assert.deepEqual(s.blockers, { contradictions: ['A', 'B'], wrongClaims: ['C: d'], low: ['checkable'], questions: ['Which page?'] });
});

test('not clear enough: an item with a blank line inside it does not end its section', () => {
  const stop = stopped('gate', reasons.notClear(85, 70, gateQuestions(['Which page?\n\nThe home one?', 'X']).text,
    list(['Title says rows.\n\nBody says columns.', 'Y']), '', null, false, list(['C\n\nmore', 'D'])), NEEDS);
  const s = one([item(8, [says(stop, 1)])]);
  assert.deepEqual(s.blockers, { contradictions: ['Title says rows.', 'Y'], wrongClaims: ['C', 'D'], low: [], questions: ['Which page?', 'X'] });
});

test('not clear enough: the last questions end at the answer line, not taking in a Missing list', () => {
  const stop = stopped('gate', reasons.notClear(55, 70, gateQuestions(['Which page?\n\nThe home one?']).text, '', '- M\n- N'), NEEDS);
  const s = one([item(8, [says(stop, 1)])]);
  assert.deepEqual(s.blockers?.questions, ['Which page?']);
});

test('not clear enough without scores or lists: empty blockers', () => {
  const stop = stopped('gate', reasons.notClear(55, 70, gateQuestions(['Which page?', 'Which width?']).text), NEEDS);
  const s = one([item(8, [says(stop, 1)])]);
  assert.deepEqual(s.blockers, { contradictions: [], wrongClaims: [], low: [], questions: ['Which page?', 'Which width?'] });
});

test('not clear enough with no questions given: no questions', () => {
  const stop = stopped('gate', reasons.notClear(55, 70, gateQuestions([]).text), NEEDS);
  const s = one([item(8, [says(stop, 1)])]);
  assert.deepEqual(s.blockers?.questions, []);
});

test('not clear enough with coded questions: each question given once, without its options', () => {
  const { text, coded } = gateQuestions([{ question: 'Which page?', options: ['home', 'about'], recommended: 0 }, 'Why?']);
  const stop = stopped('gate', reasons.notClear(55, 70, text, '', '', { clarity: 1, size: 1, checkable: 3 }, coded), NEEDS);
  const s = one([item(8, [says(stop, 1)])]);
  assert.deepEqual(s.blockers, { contradictions: [], wrongClaims: [], low: ['clarity', 'size'], questions: ['Which page?', 'Why?'] });
});

test('a stop of another kind has no blockers, even when its output quotes the sections', () => {
  const stop = stopped('implement', reasons.checkFailed('npm test', 'Contradictions:\n\n- A\n\nQuestions:\n\n- q'), NEEDS);
  const s = one([item(13, [says(stop, 1)])]);
  assert.equal(s.blockers, null);
});

test('a stop of another kind has no scores, even when its output quotes them', () => {
  const stop = stopped('implement', reasons.checkFailed('npm test', 'expected "(confidence 55 of 100, needs 70)"'), NEEDS);
  const s = one([item(13, [says(stop, 1)])]);
  assert.equal(s.label, 'a check failed');
  assert.equal(s.confidence, null);
  assert.equal(s.needs, null);
});

test('reworks counts the owner\'s rework comments on the item', () => {
  const stop = stopped('review', reasons.couldNotRework('stuck'), NEEDS);
  const s = one([item(9, [says(rework('one'), 1), says(rework('two'), 2), says(rework('not mine'), 3, 'someone'), says(stop, 4)])]);
  assert.equal(s.reworks, 2);
});

test('a draft stop is a draft', () => {
  const stop = stopped('implement', reasons.draft('https://github.com/me/web/pull/12', list(['package.json'])), NEEDS);
  const s = one([item(10, [says(stop, 1)])]);
  assert.equal(s.label, 'protected files (draft)');
  assert.equal(s.draft, true);
});

test('a stop before setup is in stopped and in setup, with its sha and files', () => {
  const stop = beforeSetup(SHA, ['package.json', 'scripts/setup.sh']);
  const r = inbox({ candidates: [item(11, [says(stop, 1)])], openIssues: [], cfg });
  assert.equal(r.stopped.length, 1);
  assert.equal(r.stopped[0].label, 'protected files (before setup)');
  assert.equal(r.setup.length, 1);
  assert.equal(r.setup[0].number, 11);
  assert.equal(r.setup[0].sha, SHA);
  assert.deepEqual(r.setup[0].files, ['package.json', 'scripts/setup.sh']);
});

test('a stop before setup with Windows line ends still names its sha', () => {
  const stop = beforeSetup(SHA, ['package.json']).replaceAll('\n', '\r\n');
  const r = inbox({ candidates: [item(14, [says(stop, 1)])], openIssues: [], cfg });
  assert.equal(r.setup.length, 1);
  assert.equal(r.setup[0].sha, SHA);
});

test('a stop before setup that quotes no approval line has no sha', () => {
  const stop = beforeSetup(SHA, ['package.json']).replace(approveSetup(SHA), 'approve it');
  const r = inbox({ candidates: [item(15, [says(stop, 1)])], openIssues: [], cfg });
  assert.equal(r.setup.length, 1);
  assert.equal(r.setup[0].sha, null);
  assert.deepEqual(r.setup[0].files, ['package.json']);
});

test('a did-not-start stop has no stage', () => {
  const stop = didNotStart('issue changed after approval', NEEDS);
  const s = one([item(16, [says(stop, 1)])]);
  assert.equal(s.stop, stop);
  assert.equal(s.at, at(1));
  assert.equal(s.stage, null);
});

test('a hand-set label has no label, stage or time', () => {
  const s = one([item(12, [says('look at this', 1)])]);
  assert.equal(s.label, null);
  assert.equal(s.at, null);
  assert.equal(s.stage, null);
  assert.equal(s.draft, false);
  assert.deepEqual(s.answers, ['look at this']);
});

test('items without agent:needs-human are not stopped', () => {
  assert.deepEqual(inbox({ candidates: [item(13, [], { labels: [] })], openIssues: [], cfg }).stopped, []);
});

test('ready: the issues readiness lets through, in sortReady order, with the whole body', () => {
  const issue = (number, o = {}) => ({ number, title: `Issue ${number}`, url: `https://github.com/me/web/issues/${number}`,
    body: `Body ${number}`, labels: [], blockedBy: [], subIssues: { total: 0, completed: 0 }, pullRequests: [],
    priority: null, effort: null, assignees: [OWNER], ...o });
  const openIssues = [
    issue(1, { priority: 'Low' }),
    issue(2, { priority: 'Urgent', effort: 'High' }),
    issue(3, { priority: 'Urgent', effort: 'Low', body: 'x'.repeat(700) }),
    issue(4, { priority: 'Urgent', labels: [config.triggers.implement] }),
  ];
  const { ready } = inbox({ candidates: [], openIssues, cfg });
  assert.deepEqual(ready.map((r) => r.number), [3, 2, 1]);
  assert.deepEqual(ready[1], { number: 2, title: 'Issue 2', url: 'https://github.com/me/web/issues/2', priority: 'Urgent',
    effort: 'High', body: 'Body 2' });
  assert.equal(ready[0].body, 'x'.repeat(700));
});

test('backlog: the open issues with the backlog label, shaped and sorted like ready, and not in ready', () => {
  const issue = (number, o = {}) => ({ number, title: `Issue ${number}`, url: `https://github.com/me/web/issues/${number}`,
    body: `Body ${number}`, labels: [], blockedBy: [], subIssues: { total: 0, completed: 0 }, pullRequests: [],
    priority: null, effort: null, assignees: [OWNER], ...o });
  const openIssues = [
    issue(1),
    issue(2, { labels: ['backlog'], priority: 'Low', body: 'x'.repeat(700) }),
    issue(3, { labels: ['backlog'], priority: 'High' }),
  ];
  const { ready, backlog } = inbox({ candidates: [], openIssues, cfg });
  assert.deepEqual(ready.map((r) => r.number), [1]);
  assert.deepEqual(backlog.map((r) => r.number), [3, 2]);
  assert.deepEqual(backlog[0], { number: 3, title: 'Issue 3', url: 'https://github.com/me/web/issues/3', priority: 'High',
    effort: null, body: 'Body 3' });
  assert.equal(backlog[1].body, 'x'.repeat(700));
});

test("ready and backlog: only the issues assigned to the factory's bot, not another bot's or nobody's", () => {
  const issue = (number, o = {}) => ({ number, title: `Issue ${number}`, url: `https://github.com/me/web/issues/${number}`,
    body: `Body ${number}`, labels: [], blockedBy: [], subIssues: { total: 0, completed: 0 }, pullRequests: [],
    priority: null, effort: null, ...o });
  const bot = { ...cfg, bot: 'web-factory' };
  const openIssues = [
    issue(1, { assignees: ['web-factory'] }),
    issue(2, { assignees: ['other-factory'] }),
    issue(3, { assignees: [] }),
    issue(4, { assignees: ['someone', 'web-factory'] }),
    issue(5, { labels: ['backlog'], assignees: ['web-factory'] }),
    issue(6, { labels: ['backlog'], assignees: ['other-factory'] }),
    issue(7, { labels: ['backlog'] }),
  ];
  const { ready, backlog } = inbox({ candidates: [], openIssues, cfg: bot });
  assert.deepEqual(ready.map((r) => r.number), [1, 4]);
  assert.deepEqual(backlog.map((r) => r.number), [5]);
});

test('open: the numbers of all open issues, labelled or not', () => {
  const issue = (number, o = {}) => ({ number, title: `Issue ${number}`, url: `https://github.com/me/web/issues/${number}`,
    body: `Body ${number}`, labels: [], blockedBy: [], subIssues: { total: 0, completed: 0 }, pullRequests: [],
    priority: null, effort: null, ...o });
  const openIssues = [issue(4), issue(2, { labels: ['backlog'] }), issue(9, { labels: [NEEDS] }), issue(7, { labels: [config.triggers.implement] })];
  assert.deepEqual(inbox({ candidates: [], openIssues, cfg }).open, [4, 2, 9, 7]);
});

// A labelled issue as gh.listCandidates gives it: the owner put the trigger on.
const labelled = (number, o = {}) => ({ number, kind: 'issue', title: `Item ${number}`, body: `Body ${number}`, author: OWNER,
  bodyEditedAt: null, labels: [config.triggers.implement], labelEvents: [{ label: config.triggers.implement, actor: OWNER, at: at(1) }],
  renames: [], comments: [], blockedBy: [], priority: null, effort: null, headRef: null, url: null, assignees: [OWNER], ...o });

test('queued: the labelled items that would run or wait, in the loop\'s order, with their stage and what they wait for', () => {
  const candidates = [
    labelled(1, { priority: 'Low' }),
    labelled(2, { priority: 'Urgent', effort: 'High', labels: [config.triggers.explore],
      labelEvents: [{ label: config.triggers.explore, actor: OWNER, at: at(1) }] }),
    labelled(3, { priority: 'Urgent', effort: 'Low', body: '## Depends on\n- #1' }),
  ];
  const openIssues = [1, 2, 3].map((number) => ({ number, title: '', url: `https://github.com/me/web/issues/${number}`, body: '',
    labels: [], blockedBy: [], subIssues: { total: 0, completed: 0 }, pullRequests: [], priority: null, effort: null }));
  const { queued } = inbox({ candidates, openIssues, cfg });
  assert.deepEqual(queued.map((q) => q.number), [3, 2, 1]);
  assert.deepEqual(queued[0], { number: 3, title: 'Item 3', url: 'https://github.com/me/web/issues/3', stage: 'implement',
    priority: 'Urgent', effort: 'Low', waitsFor: ['#1'], slot: 3 });
  assert.deepEqual(queued[1].waitsFor, []);
  assert.equal(queued[1].stage, 'explore');
});

test('queued: leaves out parked, state-labelled and unlabelled items', () => {
  const candidates = [
    labelled(1, { labels: [config.triggers.implement, NEEDS] }),
    labelled(2, { labels: [] }),
    labelled(3, { author: 'someone', bodyEditedAt: at(2) }),
    labelled(4, { labelEvents: [{ label: config.triggers.implement, actor: 'someone', at: at(1) }] }),
    labelled(5),
  ];
  assert.deepEqual(inbox({ candidates, openIssues: [], cfg }).queued.map((q) => q.number), [5]);
});

test("queued: leaves out issues assigned to another bot or to nobody", () => {
  const candidates = [labelled(1, { assignees: ['tim-factory'] }), labelled(2, { assignees: [] }), labelled(3, { assignees: [OWNER] })];
  assert.deepEqual(inbox({ candidates, openIssues: [], cfg }).queued.map((q) => q.number), [3]);
});

test('queued: a factory pull request keeps its own url', () => {
  const pr = labelled(9, { kind: 'pr', labels: [config.triggers.review], headRef: 'factory/issue-4', headRepo: 'me/web',
    url: 'https://github.com/me/web/pull/9', labelEvents: [{ label: config.triggers.review, actor: OWNER, at: at(1) }] });
  const [q] = inbox({ candidates: [pr], openIssues: [], cfg }).queued;
  assert.equal(q.url, 'https://github.com/me/web/pull/9');
  assert.equal(q.stage, 'review');
});

test('queued: each item names its slot, the issue a factory pull request belongs to', () => {
  const pr = labelled(9, { kind: 'pr', labels: [config.triggers.review], headRef: 'factory/issue-4', headRepo: 'me/web',
    url: 'https://github.com/me/web/pull/9', labelEvents: [{ label: config.triggers.review, actor: OWNER, at: at(1) }] });
  const queued = inbox({ candidates: [pr, labelled(5)], openIssues: [], cfg }).queued;
  assert.deepEqual(queued.map((q) => [q.number, q.slot]), [[5, 5], [9, 4]]);
});

test('a needs-decision stop carries the explore write-up, any other stop none', () => {
  const at = '2026-12-08T00:00:00Z';
  const of = (reason) => one([{ number: 1, kind: 'issue', title: 't', body: '', labels: [NEEDS], headRef: null, assignees: [cfg.owner], comments: [
    { author: cfg.owner, body: explore('Use knip.', false, false), at },
    { author: cfg.owner, body: stopped('explore', reason, NEEDS), at },
  ] }]);
  assert.match(of(reasons.needsDecision('agent:explore', 'agent:implement')).writeup, /^Use knip\./);
  assert.equal(of(reasons.noChanges()).writeup, null);
});
