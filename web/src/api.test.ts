import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  access, call, changeSetting, connect, history, historyRun, pathOf, resetSetting, settings, stats,
} from './api';

class FakeEventSource {
  static last: FakeEventSource;
  url: string;
  closed = false;
  onerror: (() => void) | null = null;
  listeners: Record<string, ((e: MessageEvent) => void)[]> = {};
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: string) {
    for (const fn of this.listeners[type] ?? []) fn(new MessageEvent(type, { data }));
  }
  fail() {
    this.onerror?.();
  }
}

let calls: string[];
let fetchUrls: string[];
let aborted: boolean;

function fakeFetch(status: number) {
  vi.stubGlobal('fetch', (url: string, init?: { signal?: AbortSignal }) => {
    fetchUrls.push(url);
    init?.signal?.addEventListener('abort', () => { aborted = true; });
    return Promise.resolve({ status });
  });
}

const on = {
  state: (s: unknown) => calls.push(`state ${JSON.stringify(s)}`),
  lost: () => calls.push('lost'),
  loggedOut: () => calls.push('loggedOut'),
};

beforeEach(() => {
  calls = [];
  fetchUrls = [];
  aborted = false;
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('a state event reaches state() parsed', () => {
  fakeFetch(200);
  connect(on);
  expect(FakeEventSource.last.url).toBe('/api/events');
  FakeEventSource.last.emit('state', '{"repo":"acme/score-pad","runs":[]}');
  expect(calls).toEqual(['state {"repo":"acme/score-pad","runs":[]}']);
});

test('an error while the factory still knows us only calls lost()', async () => {
  fakeFetch(200);
  connect(on);
  FakeEventSource.last.fail();
  await vi.waitFor(() => expect(fetchUrls).toEqual(['/api/events']));
  await new Promise((r) => setTimeout(r, 0));
  expect(calls).toEqual(['lost']);
  expect(FakeEventSource.last.closed).toBe(false);
  expect(aborted).toBe(true);
});

test('an error with a 401 calls lost() then loggedOut() and closes the source', async () => {
  fakeFetch(401);
  connect(on);
  FakeEventSource.last.fail();
  await vi.waitFor(() => expect(calls).toEqual(['lost', 'loggedOut']));
  expect(FakeEventSource.last.closed).toBe(true);
  expect(aborted).toBe(true);
});

test('a failed status check counts as offline only', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
  connect(on);
  FakeEventSource.last.fail();
  await new Promise((r) => setTimeout(r, 0));
  expect(calls).toEqual(['lost']);
});

test('the returned function closes the source', () => {
  fakeFetch(200);
  const close = connect(on);
  close();
  expect(FakeEventSource.last.closed).toBe(true);
});

type Sent = { url: string; method?: string; headers?: Record<string, string>; body?: string };
let sent: Sent[];

/** A fetch that answers `status` with `text`, and keeps what each call sent. */
function answers(status: number, text: string) {
  sent = [];
  vi.stubGlobal('fetch', (url: string, init: Omit<Sent, 'url'> = {}) => {
    sent.push({ url, ...init });
    return Promise.resolve(new Response(text, { status }));
  });
}

test('call fills the path and sends the body as JSON', async () => {
  answers(200, '{"approved":7,"stage":"explore"}');
  const r = await call('POST /api/issues/:target/:n/approve', { target: 'score-pad', n: 7 }, { stage: 'explore' });
  expect(r).toEqual({ ok: true, answer: { approved: 7, stage: 'explore' } });
  expect(sent).toEqual([{ url: '/api/issues/score-pad/7/approve', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"stage":"explore"}' }]);
});

test('a read sends no body', async () => {
  answers(200, '{"stopped":[],"ready":[],"setup":[]}');
  const r = await call('GET /api/inbox', {});
  expect(r).toEqual({ ok: true, answer: { stopped: [], ready: [], setup: [] } });
  expect(sent).toEqual([{ url: '/api/inbox', method: 'GET' }]);
});

test('a write without a body still says it is JSON, or the server refuses it', async () => {
  answers(200, '{"stopped":7}');
  const r = await call('POST /api/runs/:target/:issue/stop', { target: 'score-pad', issue: 7 });
  expect(r).toEqual({ ok: true, answer: { stopped: 7 } });
  expect(sent).toEqual([{ url: '/api/runs/score-pad/7/stop', method: 'POST', headers: { 'content-type': 'application/json' } }]);
});

test('a param can be a name, and is encoded', async () => {
  answers(200, '{"settings":[]}');
  await call('DELETE /api/settings/:key', { key: 'max runs' });
  expect(sent).toEqual([{ url: '/api/settings/max%20runs', method: 'DELETE', headers: { 'content-type': 'application/json' } }]);
});

test.each([409, 502])('a %i answers the server\'s error', async (status) => {
  answers(status, '{"error":"#7 has no session running"}');
  expect(await call('POST /api/runs/:target/:issue/stop', { target: 'score-pad', issue: 7 })).toEqual({ ok: false, status, error: '#7 has no session running' });
});

test('a 401 answers its status, so the page can show it is logged out', async () => {
  answers(401, '{"error":"log in again"}');
  expect(await call('GET /api/inbox', {})).toEqual({ ok: false, status: 401, error: 'log in again' });
});

test('a network failure answers status 0', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
  expect(await call('GET /api/inbox', {})).toEqual({ ok: false, status: 0, error: 'The factory did not answer.' });
});

test('a param that is not in the path goes into the query string, and one left undefined is left out', async () => {
  answers(200, '{}');
  await call('GET /api/stats', { days: 7, fresh: 1 });
  await call('GET /api/history/:target/:issue', { target: 'score-pad', issue: 8, fresh: undefined });
  await call('GET /api/history', { stage: 'review', outcome: 'merged' });
  expect(sent.map((s) => s.url)).toEqual(['/api/stats?days=7&fresh=1', '/api/history/score-pad/8', '/api/history?stage=review&outcome=merged']);
});

test('pathOf builds the path call() asks, for a key of the kept reads', () => {
  expect(pathOf('GET /api/history/:target/:issue', { target: 'score-pad', issue: 409 })).toBe('/api/history/score-pad/409');
  expect(pathOf('GET /api/stats', { days: 30 })).toBe('/api/stats?days=30');
  expect(pathOf('DELETE /api/settings/:key', { key: 'a b' })).toBe('/api/settings/a%20b');
});

test('a query param the route does not take is a type error', () => {
  answers(200, '{}');
  // @ts-expect-error the inbox takes no days
  void call('GET /api/inbox', { days: 7 });
  expect(sent).toHaveLength(1);
});

test('an error body that is not JSON answers the status', async () => {
  answers(502, '<html>Bad Gateway</html>');
  expect(await call('GET /api/inbox', {})).toEqual({ ok: false, status: 502, error: 'the factory answered 502' });
});

test('a missing param throws and sends nothing', () => {
  answers(200, '{}');
  // @ts-expect-error retry needs :n
  expect(() => call('POST /api/items/:target/:n/retry', { target: 'score-pad' }, {})).toThrow(/\bn\b/);
  expect(sent).toEqual([]);
});

test('a write without its body is a type error', () => {
  answers(200, '{}');
  // @ts-expect-error approve takes { stage }
  void call('POST /api/issues/:target/:n/approve', { target: 'score-pad', n: 7 });
  expect(sent).toHaveLength(1);
});

const SETTINGS = '{"settings":[{"key":"pollSec","value":60,"source":"page","editable":true,"applies":"now","fileValue":120}],"restartNeeded":[]}';

test('settings() reads every setting', async () => {
  answers(200, SETTINGS);
  const r = await settings();
  expect(r).toEqual({ ok: true, answer: JSON.parse(SETTINGS) });
  expect(sent).toEqual([{ url: '/api/settings', method: 'GET' }]);
});

test('changeSetting() sends the one key and its value', async () => {
  answers(200, SETTINGS);
  await changeSetting('turns', { implement: 90 });
  expect(sent).toEqual([{ url: '/api/settings', method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"turns":{"implement":90}}' }]);
});

test('changeSetting() answers the server\'s error', async () => {
  answers(400, '{"error":"maxParallel must be a whole number of at least 1"}');
  expect(await changeSetting('maxParallel', 0)).toEqual({ ok: false, status: 400, error: 'maxParallel must be a whole number of at least 1' });
});

test('resetSetting() deletes the page\'s change of the key', async () => {
  answers(200, SETTINGS);
  await resetSetting('pollSec');
  expect(sent).toEqual([{ url: '/api/settings/pollSec', method: 'DELETE', headers: { 'content-type': 'application/json' } }]);
});

test('access() reads the addresses', async () => {
  answers(200, '{"local":"http://127.0.0.1:7777","home":null,"homeLink":null,"fingerprint":null}');
  expect(await access()).toEqual({ ok: true, answer: { local: 'http://127.0.0.1:7777', home: null, homeLink: null, fingerprint: null } });
  expect(sent).toEqual([{ url: '/api/access', method: 'GET' }]);
});

test('history() reads every past run', async () => {
  answers(200, '{"runs":[]}');
  expect(await history()).toEqual({ ok: true, answer: { runs: [] } });
  expect(sent).toEqual([{ url: '/api/history', method: 'GET' }]);
});

test("historyRun(target, issue) reads one issue's runs, and an unknown issue answers 404", async () => {
  answers(404, '{"error":"#8 has no run logs"}');
  expect(await historyRun('score-pad', 8)).toEqual({ ok: false, status: 404, error: '#8 has no run logs' });
  expect(sent).toEqual([{ url: '/api/history/score-pad/8', method: 'GET' }]);
});

test('the factory\'s stop route answers the step taken', async () => {
  answers(200, '{"step":"finish"}');
  expect(await call('POST /api/factory/stop', {})).toEqual({ ok: true, answer: { step: 'finish' } });
  expect(sent).toEqual([{ url: '/api/factory/stop', method: 'POST', headers: { 'content-type': 'application/json' } }]);
});

test('retry posts {}, or the answer', async () => {
  answers(200, '{"retried":7}');
  expect(await call('POST /api/items/:target/:n/retry', { target: 'score-pad', n: 7 }, {})).toEqual({ ok: true, answer: { retried: 7 } });
  await call('POST /api/items/:target/:n/retry', { target: 'score-pad', n: 7 }, { answer: 'Use three columns.' });
  expect(sent.map((s) => [s.url, s.method, s.body])).toEqual([
    ['/api/items/score-pad/7/retry', 'POST', '{}'],
    ['/api/items/score-pad/7/retry', 'POST', '{"answer":"Use three columns."}'],
  ]);
});

test('the setup diff is read, and approve-setup posts the sha', async () => {
  const sha = 'a'.repeat(40);
  answers(200, JSON.stringify({ sha, files: ['package.json'], diff: '' }));
  expect(await call('GET /api/items/:target/:n/setup-diff', { target: 'score-pad', n: 7 })).toEqual({ ok: true, answer: { sha, files: ['package.json'], diff: '' } });
  answers(200, JSON.stringify({ approvedSetup: 7, sha }));
  expect(await call('POST /api/items/:target/:n/approve-setup', { target: 'score-pad', n: 7 }, { sha })).toEqual({ ok: true, answer: { approvedSetup: 7, sha } });
  expect(sent[0]).toMatchObject({ url: '/api/items/score-pad/7/approve-setup', method: 'POST', body: JSON.stringify({ sha }) });
});

test('a write the server refuses answers its error', async () => {
  answers(409, '{"error":"#7 is not waiting for you"}');
  expect(await call('POST /api/items/:target/:n/retry', { target: 'score-pad', n: 7 }, {})).toEqual({ ok: false, status: 409, error: '#7 is not waiting for you' });
});

test('stats(7) reads the last 7 days', async () => {
  answers(200, '{"days":7}');
  expect(await stats(7)).toEqual({ ok: true, answer: { days: 7 } });
  expect(sent).toEqual([{ url: '/api/stats?days=7', method: 'GET' }]);
});

test('stats of one target asks for that target', async () => {
  answers(200, '{"days":7}');
  await stats(7, false, 'web');
  expect(sent.map((s) => s.url)).toEqual(['/api/stats?days=7&target=web']);
});

test('stats answers the server\'s error', async () => {
  answers(502, '{"error":"gh failed"}');
  expect(await stats(90)).toEqual({ ok: false, status: 502, error: 'gh failed' });
});

test('history, historyRun and stats ask the server to read gh again with fresh', async () => {
  answers(200, '{}');
  await history(true);
  await historyRun('score-pad', 8, true);
  await stats(7, true);
  expect(sent.map((s) => s.url)).toEqual(['/api/history?fresh=1', '/api/history/score-pad/8?fresh=1', '/api/stats?days=7&fresh=1']);
});

test('an ok answer that is not JSON answers its status and does not throw', async () => {
  answers(200, '{"runs":[');
  expect(await history()).toEqual({ ok: false, status: 200, error: 'The factory did not answer with JSON.' });
  expect(await stats(7)).toEqual({ ok: false, status: 200, error: 'The factory did not answer with JSON.' });
  expect(await call('POST /api/runs/:target/:issue/stop', { target: 'score-pad', issue: 7 })).toEqual({ ok: false, status: 200, error: 'The factory did not answer with JSON.' });
});
