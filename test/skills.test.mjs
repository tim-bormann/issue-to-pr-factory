import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

describe('factory resolve stops', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const SKILL = readFileSync(join(ROOT, 'factory-resolve-stops', 'SKILL.md'), 'utf8');

  test('the repo ships the skill with its frontmatter and start phrases', () => {
    const front = SKILL.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(front, 'frontmatter');
    assert.match(front[1], /^name: factory-resolve-stops$/m);
    for (const words of ['factory inbox', 'answer the factory', 'what is the factory waiting for', 'resolve stops', '/factory-resolve-stops'])
      assert.ok(front[1].includes(words), words);
  });

  test('the shipped skill finds stops with stops.mjs and acts only on approve', () => {
    assert.ok(SKILL.includes('node <factoryDir>/stops.mjs'));
    assert.match(SKILL, /oldest first/);
    assert.match(SKILL, /approve \/ edit \/ skip/);
    assert.match(SKILL, /never starts? with 🏭/);
  });

  test('the shipped skill adds agent:implement back before a hand fix on an implement draft', () => {
    const row = SKILL.split('\n').find((line) => line.startsWith('| existing test changed, protected file'));
    assert.ok(row, 'hand fix row');
    assert.match(row, /implement draft/);
    assert.match(row, /add `agent:implement`, then remove `agent:needs-human`/);
    const start = SKILL.indexOf('- **Hand fix:**');
    assert.ok(start >= 0, 'hand fix bullet');
    const bullet = SKILL.slice(start, SKILL.indexOf('\n- **', start + 1));
    const add = bullet.indexOf("gh api repos/<repo>/issues/<n>/labels -f 'labels[]=agent:implement'");
    const remove = bullet.indexOf('gh api -X DELETE repos/<repo>/issues/<n>/labels/agent:needs-human');
    assert.ok(add >= 0, 'adds agent:implement');
    assert.ok(remove > add, 'removes agent:needs-human after adding agent:implement');
  });

  test('the shipped skill lists only the current target when currentTargetOnly is true', () => {
    assert.ok(SKILL.includes('node <factoryDir>/stops.mjs --current'));
    assert.match(SKILL, /`currentTargetOnly`/);
    assert.match(SKILL, /Missing means `false`/);
    assert.doesNotMatch(SKILL, /gh search|gh issue view/);
  });

  test('the skill ships an example config and keeps the real one out of git', () => {
    const example = JSON.parse(readFileSync(join(ROOT, 'factory-resolve-stops', 'config.example.json'), 'utf8'));
    assert.deepEqual(Object.keys(example).sort(), ['currentTargetOnly', 'factoryDir', 'notebookId', 'owner']);
    assert.equal(example.notebookId, null);
    assert.equal(example.currentTargetOnly, false);
    const ignored = execFileSync('git', ['check-ignore', 'factory-resolve-stops/config.json'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(ignored.trim(), 'factory-resolve-stops/config.json');
  });
});

describe('factory approve issues: priority and effort', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const SKILL = readFileSync(join(ROOT, 'factory-approve-issues', 'SKILL.md'), 'utf8');
  const at = (text) => { const i = SKILL.indexOf(text); assert.ok(i >= 0, text); return i; };

  test('the skill rates the ready issues that miss a value in one table, before the walk-through', () => {
    assert.ok(at('. Rate priority and effort') < at('. Read one issue'), 'rating comes before the walk-through');
    assert.match(SKILL, /one table/);
    assert.match(SKILL, /one-line reason/);
    assert.match(SKILL, /never overwrite/i);
    assert.match(SKILL, /approves no work/);
  });

  test('the skill says how to set a field value and how to find its id', () => {
    assert.ok(SKILL.includes("gh api -X POST repos/<repo>/issues/<n>/issue-field-values -H 'X-GitHub-Api-Version: 2026-03-10' --input <file>"));
    assert.doesNotMatch(SKILL, /\|\s*gh |--input -(?!\S)/, 'no gh behind a pipe');
    assert.ok(SKILL.includes('{"issue_field_values":[{"field_id":<id>,"value":"High"}]}'));
    assert.match(SKILL, /fullDatabaseId/);
    assert.match(SKILL, /issueFields/);
  });

  test('the skill walks the ready list in priority order and copes with a repo without the fields', () => {
    assert.match(SKILL, /`priority` and `effort`/);
    assert.match(SKILL, /in that order/);
    assert.match(SKILL, /without the fields/);
  });
});

describe('factory approve issues: sharpen first', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const SKILL = readFileSync(join(ROOT, 'factory-approve-issues', 'SKILL.md'), 'utf8');
  const at = (text) => { const i = SKILL.indexOf(text); assert.ok(i >= 0, text); return i; };

  test('the skill names the sections a sharpened issue has and how acceptance criteria are written', () => {
    const part = SKILL.slice(at('## Sharpen an issue'));
    for (const name of ['## Problem', '## What to build', '## Acceptance criteria', '## Tests that change', '## Protected files that change'])
      assert.ok(part.includes(`\`${name}\``), name);
    assert.match(part, /check a test can make/);
    assert.match(part, /at most one failure case/);
  });

  test('the skill reads the code read-only before drafting', () => {
    const part = SKILL.slice(at('## Sharpen an issue'));
    assert.match(part, /read-only/);
    assert.ok(part.indexOf('Read the code') >= 0 && part.indexOf('Read the code') < part.indexOf('Draft the'), 'reading comes before drafting');
  });

  test('the skill checks the draft against the issue and comments before showing it', () => {
    const part = SKILL.slice(at('## Sharpen an issue'));
    assert.ok(part.indexOf('Check the draft') > part.indexOf('Draft the'), 'the check comes after drafting');
    assert.match(part, /the issue, its comments or the code/);
    assert.match(part, /remove it, or turn it into a question for the owner/);
  });
});

describe('factory skills change labels and bodies with gh api', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (name) => readFileSync(join(ROOT, name, 'SKILL.md'), 'utf8');

  test('neither skill uses gh issue edit or gh pr edit, and each says why', () => {
    for (const name of ['factory-resolve-stops', 'factory-approve-issues']) {
      const skill = read(name);
      assert.doesNotMatch(skill, /gh (issue|pr) edit/, name);
      assert.match(skill, /classic project cards/, name);
    }
  });

  test('resolve stops removes agent:needs-human with a REST DELETE', () => {
    assert.ok(read('factory-resolve-stops').includes('gh api -X DELETE repos/<repo>/issues/<n>/labels/agent:needs-human'));
  });

  test('resolve stops writes out the relabel as gh api calls', () => {
    const skill = read('factory-resolve-stops');
    const relabel = skill.slice(skill.indexOf('- **Relabel:**'));
    assert.ok(relabel.includes("gh api repos/<repo>/issues/<n>/labels -f 'labels[]=agent:implement'"));
    assert.ok(relabel.includes('gh api -X DELETE repos/<repo>/issues/<n>/labels/agent:explore'));
    assert.ok(relabel.includes('gh api -X DELETE repos/<repo>/issues/<n>/labels/agent:needs-human'));
  });

  test('approve issues replaces the body with PATCH and adds the label with gh api', () => {
    const skill = read('factory-approve-issues');
    assert.ok(skill.includes('gh api -X PATCH repos/<repo>/issues/87 -F body=@<file>'));
    assert.ok(skill.includes("gh api repos/<repo>/issues/87/labels -f 'labels[]=agent:implement'"));
    assert.ok(skill.includes("gh api repos/<repo>/issues/<n>/labels -f 'labels[]=agent:implement'"));
  });
});
