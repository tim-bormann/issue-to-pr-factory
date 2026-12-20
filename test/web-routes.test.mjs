import { test } from 'node:test';
import assert from 'node:assert/strict';
import { match, readJson } from '../lib/web-routes.mjs';

const stop = () => ({ status: 200, body: {} });
const list = () => ({ status: 200, body: [] });
const routes = { 'POST /api/runs/:issue/stop': stop, 'GET /api/inbox': list };

test('match finds a route and gives its params as numbers', () => {
  assert.deepEqual(match('POST', '/api/runs/12/stop', routes), { handler: stop, params: { issue: 12 } });
});

test('match finds a route without params', () => {
  assert.deepEqual(match('GET', '/api/inbox', routes), { handler: list, params: {} });
});

test('a param must be digits only', () => {
  assert.equal(match('POST', '/api/runs/abc/stop', routes), null);
  assert.equal(match('POST', '/api/runs/1a/stop', routes), null);
  assert.equal(match('POST', '/api/runs//stop', routes), null);
});

test('match needs the whole path', () => {
  assert.equal(match('POST', '/api/runs/12/stop/x', routes), null);
  assert.equal(match('POST', '/api/runs/12', routes), null);
});

test('match needs the method', () => {
  assert.equal(match('GET', '/api/runs/12/stop', routes), null);
  assert.equal(match('DELETE', '/api/runs/12/stop', routes), null);
});

test('readJson takes an empty body as {}', () => {
  assert.deepEqual(readJson(''), { ok: true, value: {} });
});

test('readJson parses JSON', () => {
  assert.deepEqual(readJson('{"a":1}'), { ok: true, value: { a: 1 } });
});

test('readJson refuses what is not JSON with a plain error', () => {
  for (const text of ['not json', '[1']) {
    const r = readJson(text);
    assert.equal(r.ok, false, text);
    assert.equal(typeof (/** @type {any} */ (r).error), 'string');
    assert.notEqual(/** @type {any} */ (r).error, '');
  }
});

const reset = () => ({ status: 200, body: {} });
const keyed = { 'DELETE /api/settings/:key': reset, 'POST /api/runs/:issue/stop': stop };

test('a :key part matches one segment of letters, and stays text', () => {
  assert.deepEqual(match('DELETE', '/api/settings/pollSec', keyed), { handler: reset, params: { key: 'pollSec' } });
});

test('a :key part refuses digits, other signs, an empty segment and a longer path', () => {
  for (const path of ['/api/settings/12', '/api/settings/poll_sec', '/api/settings/poll-sec', '/api/settings/', '/api/settings/pollSec/x', '/api/settings/%2e%2e']) {
    assert.equal(match('DELETE', path, keyed), null, path);
  }
});

test('a :key part does not change the digit parts of other routes', () => {
  assert.equal(match('POST', '/api/runs/abc/stop', keyed), null);
  assert.deepEqual(match('POST', '/api/runs/12/stop', keyed), { handler: stop, params: { issue: 12 } });
});

const retry = () => ({ status: 200, body: {} });
const named = { 'POST /api/items/:target/:n/retry': retry };

test('a :target part matches one segment of a target name, and stays text', () => {
  assert.deepEqual(match('POST', '/api/items/job-search/12/retry', named), { handler: retry, params: { target: 'job-search', n: 12 } });
  assert.deepEqual(match('POST', '/api/items/web2.v_1/12/retry', named), { handler: retry, params: { target: 'web2.v_1', n: 12 } });
});

test('a :target part refuses an empty segment, dots first, other signs and an encoded slash', () => {
  for (const path of ['/api/items//12/retry', '/api/items/../12/retry', '/api/items/.web/12/retry', '/api/items/a%2Fb/12/retry', '/api/items/a b/12/retry']) {
    assert.equal(match('POST', path, named), null, path);
  }
});
