import { expect, test } from 'vitest';
import { appliesText, fieldText, fingerprintGroups, parseField, sourceText, sourceTitle, trustText, whereToChange } from './settings';

test('a field shows numbers and names as they are, turns as "type n" pairs, and no budget as empty', () => {
  expect(fieldText(120)).toBe('120');
  expect(fieldText('claude-opus-5-5')).toBe('claude-opus-5-5');
  expect(fieldText({ gate: 10, implement: 60 })).toBe('gate 10 · implement 60');
  expect(fieldText(null)).toBe('');
});

test('a number field sends a number', () => {
  expect(parseField('pollSec', ' 60 ')).toBe(60);
  expect(parseField('maxBudgetUsd', '8.5')).toBe(8.5);
});

test('an empty budget sends null: no budget', () => {
  expect(parseField('maxBudgetUsd', '  ')).toBe(null);
});

test('text that is not a number is sent as it is, so the server says what is allowed', () => {
  expect(parseField('maxParallel', 'three')).toBe('three');
  expect(parseField('pollSec', '')).toBe('');
});

test('a model field sends the name as typed', () => {
  expect(parseField('model', 'claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
});

test('a private source ways field sends a map of URLs to ways, and empty as none chosen', () => {
  const sep = ' ' + fieldText({ a: 1, b: 2 }).split(' ')[2] + ' '; // the separator the field shows between pairs
  expect(parseField('privateSourceWays', `https://github.com/o/a token${sep}https://github.com/o/b mirror`))
    .toEqual({ 'https://github.com/o/a': 'token', 'https://github.com/o/b': 'mirror' });
  expect(parseField('privateSourceWays', '  ')).toEqual({});
  expect(parseField('privateSourceWays', 'https://github.com/o/a')).toBe('https://github.com/o/a');
  expect(fieldText({ 'https://github.com/o/a': 'token' })).toBe('https://github.com/o/a token');
});

test('a turns field sends a map of whole numbers', () => {
  expect(parseField('turns', 'gate 10 · implement 60')).toEqual({ gate: 10, implement: 60 });
  expect(parseField('turns', '')).toEqual({});
});

test('a turns field that does not read as pairs is sent as it is', () => {
  expect(parseField('turns', 'gate ten')).toBe('gate ten');
});

test('when a change applies, in the row\'s words', () => {
  expect(['now', 'next session', 'next run', 'restart'].map((a) => appliesText(a as never)))
    .toEqual(['applies now', 'next session', 'next run', 'after restart']);
});

test('the source chip names local.mjs, and both kinds of defaults as default', () => {
  expect(['default', 'config', 'local', 'target', 'page'].map((s) => sourceText(s as never)))
    .toEqual(['default', 'default', 'local.mjs', 'target', 'page']);
});

test('a trust setting is changed in local.mjs when it is set there, else in the target file', () => {
  expect(whereToChange('local', 'score-pad')).toBe('local.mjs');
  expect(whereToChange('target', 'score-pad')).toBe('targets/score-pad.mjs');
  expect(whereToChange('default', 'score-pad')).toBe('targets/score-pad.mjs');
});

test('a trust value reads as plain text', () => {
  expect(trustText(['npm ci', 'npm test'])).toBe('npm ci · npm test');
  expect(trustText({ NODE_ENV: '…', CI: '…' })).toBe('NODE_ENV=… · CI=…');
  expect(trustText(true)).toBe('on');
  expect(trustText(false)).toBe('off');
  expect(trustText(null)).toBe('not set');
  expect(trustText([])).toBe('none');
  expect(trustText(7777)).toBe('7777');
  expect(trustText({ ready: 'agent:ready', stops: ['a', 'b'] })).toBe('ready=agent:ready · stops=a, b');
});

test('the fingerprint shows in groups of four, without the colons', () => {
  expect(fingerprintGroups('3F:A2:91:C4:0B:7E')).toEqual(['3FA2', '91C4', '0B7E']);
});

test('the source chip says on hover where the value comes from', () => {
  expect(['default', 'config', 'local', 'target', 'page'].map((s) => sourceTitle(s as never))).toEqual([
    'The built-in default', 'The built-in default', "Set in local.mjs, this computer's own file", "Set in the target's file",
    "Set on this page; the file keeps its own value underneath",
  ]);
});

test('a command reads as the command and its arguments, with spaces', () => {
  expect(trustText([['npm', ['ci']]])).toBe('npm ci');
  expect(trustText([['npm', ['test']], ['npm', ['run', 'e2e']]])).toBe('npm test · npm run e2e');
});

test('a plain list in a trust value stays a list', () => {
  expect(trustText(['test/', 'e2e/'])).toBe('test/ · e2e/');
});
