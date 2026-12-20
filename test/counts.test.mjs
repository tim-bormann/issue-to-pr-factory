// What stats.mjs and the cockpit's Stats count: factory pull requests by outcome, and stops by label.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { countPullRequests, groupStops } from '../lib/counts.mjs';

describe('counts', () => {
  const cfg = { repo: 'dennis-brutski/demo', owner: 'dennis-brutski', states: { needsHuman: 'agent:needs-human' } };
  const pr = (ref, state, extra = {}) => ({ number: 1, ref, repo: 'dennis-brutski/demo', state, merged: state === 'merged', at: '2026-11-10T10:00:00Z', author: 'dennis-brutski', ...extra });
  const stopped = (reason, stage = 'implement') => `🏭 **Factory stopped (${stage}).**\n\n${reason}\n\nRemove the \`agent:needs-human\` label to try again.`;
  const notStarted = (reason) => `🏭 **Factory did not start.**\n\nThe ${reason}. Check it, then remove the \`agent:needs-human\` label to approve it again.`;
  const c = (body, extra = {}) => ({ author: 'dennis-brutski', body, at: '2026-11-10T10:00:00Z', ...extra });

  test('countPullRequests counts factory branches of the target repo by outcome', () => {
    const prs = [
      pr('factory/issue-1', 'merged'), pr('factory/issue-2', 'merged'), pr('factory/issue-3', 'closed'),
      pr('factory/issue-4', 'open'),
      pr('feature/x', 'merged'), // not a factory branch
      pr('factory/issue-5', 'merged', { repo: 'mallory/demo' }), // a fork
      pr('factory/issue-6', 'open', { repo: null }), // a deleted fork
    ];
    assert.deepEqual(countPullRequests(prs, cfg), { opened: 4, merged: 2, closedUnmerged: 1, open: 1 });
  });

  test("countPullRequests counts only the pull requests the factory's bot opened", () => {
    const bot = { ...cfg, bot: 'dennis-factory' };
    const prs = [pr('factory/issue-1', 'merged', { author: 'dennis-factory' }), pr('factory/issue-2', 'open', { author: 'tim-factory' }),
      pr('factory/issue-3', 'open', { author: 'Dennis-Factory' })];
    assert.deepEqual(countPullRequests(prs, bot), { opened: 2, merged: 1, closedUnmerged: 0, open: 1 });
  });

  test('countPullRequests with since leaves out older pull requests', () => {
    const prs = [pr('factory/issue-1', 'merged', { at: '2026-11-01T23:59:59Z' }), pr('factory/issue-2', 'open', { at: '2026-11-02T00:00:00Z' })];
    assert.deepEqual(countPullRequests(prs, cfg, '2026-11-02'), { opened: 1, merged: 0, closedUnmerged: 0, open: 1 });
  });

  test('groupStops counts the owner\'s stop comments by label, most first', () => {
    const comments = [
      c(stopped('The agent produced no changes.')),
      c(stopped('`npm test` failed when the factory ran the checks:\n\n```\nx\n```')),
      c(stopped('`npm test` failed when the factory ran the checks:\n\n```\ny\n```')),
      c(stopped('There are no new comments from you since the last push.', 'review')), // says nothing about the code
      c(stopped('The agent produced no changes.'), { author: 'mallory' }), // not the owner
      c('🏭 Pull request: https://github.com/dennis-brutski/demo/pull/3'), // not a stop
      c(notStarted('issue text was edited after it was approved'), { author: 'Dennis-Brutski' }),
    ];
    assert.deepEqual(groupStops(comments, cfg), [['a check failed', 2], ['edited after approval', 1], ['no changes', 1]]);
  });

  test("with a bot, groupStops counts the bot's stops, not the owner's", () => {
    const comments = [c(stopped('`npm test` failed when the factory ran the checks:\n\n```\nx\n```')),
      c(stopped('The agent produced no changes.'), { author: 'dennis-factory' })];
    assert.deepEqual(groupStops(comments, { ...cfg, bot: 'dennis-factory' }), [['no changes', 1]]);
  });

  test('groupStops with since leaves out older comments', () => {
    const comments = [c(stopped('The agent produced no changes.'), { at: '2026-11-01T10:00:00Z' }), c(stopped('The agent produced no changes.'), { at: '2026-11-02T00:00:00Z' })];
    assert.deepEqual(groupStops(comments, cfg, '2026-11-02'), [['no changes', 1]]);
  });
});
