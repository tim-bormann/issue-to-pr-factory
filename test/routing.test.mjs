import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOwn, notOwn, isFactoryPull } from '../lib/routing.mjs';

const cfg = { owner: 'dennis-brutski', bot: 'dennis-factory' };
const issue = (assignees) => ({ number: 1, kind: 'issue', author: 'dennis-brutski', assignees });
const pr = (author) => ({ number: 2, kind: 'pr', author, assignees: [] });

test("an issue assigned to the factory's bot is its own, among other assignees too, in any case", () => {
  assert.equal(isOwn(issue(['dennis-factory']), cfg), true);
  assert.equal(isOwn(issue(['tim-factory', 'Dennis-Factory']), cfg), true);
  assert.equal(notOwn(issue(['dennis-factory']), cfg), null);
});

test('an issue assigned to another bot is skipped', () => {
  assert.equal(isOwn(issue(['tim-factory']), cfg), false);
  assert.deepEqual(notOwn(issue(['tim-factory']), cfg), { action: 'skip', reason: 'not assigned to dennis-factory' });
});

test('an issue assigned to nobody is skipped', () => {
  assert.equal(isOwn(issue([]), cfg), false);
  assert.equal(isOwn(issue(undefined), cfg), false);
  assert.deepEqual(notOwn(issue([]), cfg), { action: 'skip', reason: 'not assigned to dennis-factory' });
});

test('without a bot, an issue goes to the factory by assigning it to the owner', () => {
  assert.equal(isOwn(issue(['dennis-brutski']), { owner: 'dennis-brutski' }), true);
  assert.equal(isOwn(issue(['tim-factory']), { owner: 'dennis-brutski' }), false);
});

test('a pull request needs no assignee: it is the factory\'s when its bot opened it', () => {
  assert.equal(isOwn(pr('dennis-factory'), cfg), true);
  assert.equal(isOwn(pr('tim-factory'), cfg), false);
  assert.deepEqual(notOwn(pr('tim-factory'), cfg), { action: 'skip', reason: 'not opened by dennis-factory' });
});

test("a factory pull request: a factory branch of the repo itself, opened by the factory's bot", () => {
  const who = { owner: 'dennis', bot: 'dennis-factory', repo: 'me/web' };
  const pr = (o = {}) => ({ headRef: 'factory/issue-7', headRepo: 'me/web', author: 'dennis-factory', ...o });
  assert.equal(isFactoryPull(pr(), who), true);
  assert.equal(isFactoryPull(pr({ author: 'tim-factory' }), who), false);
  assert.equal(isFactoryPull(pr({ author: undefined }), who), false);
  assert.equal(isFactoryPull(pr({ headRef: 'feature-x' }), who), false);
  assert.equal(isFactoryPull(pr({ headRef: null }), who), false);
  assert.equal(isFactoryPull(pr({ headRepo: 'mallory/web' }), who), false);
  assert.equal(isFactoryPull(pr({ headRepo: null }), who), false);
});
