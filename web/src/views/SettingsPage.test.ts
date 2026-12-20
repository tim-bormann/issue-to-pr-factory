import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Access, Settings } from '../types';
import SettingsPage from './SettingsPage.vue';

const TOKEN = 'secret-token-123';

const SETTINGS: Settings = {
  settings: [
    { key: 'pollSec', value: 120, source: 'target', editable: true, applies: 'now', fileValue: 120 },
    { key: 'maxParallel', value: 3, source: 'page', editable: true, applies: 'now', fileValue: 2 },
    { key: 'model', value: 'claude-opus-5-5', source: 'local', editable: true, applies: 'next session', fileValue: 'claude-opus-5-5' },
    { key: 'maxBudgetUsd', value: 8, source: 'default', editable: true, applies: 'next run', fileValue: 8 },
    { key: 'maxParallelChecks', value: 1, source: 'default', editable: true, applies: 'restart', fileValue: 1 },
    { key: 'owner', value: 'acme', source: 'local', editable: false, applies: 'restart' },
    { key: 'bot', value: null, source: 'config', editable: false, applies: 'restart' },
    { key: 'webPort', value: 4711, source: 'default', editable: false, applies: 'restart' },
    { key: 'webHost', value: 'lan', source: 'target', editable: false, applies: 'restart' },
    { key: 'setup', value: ['npm ci'], source: 'target', editable: false, applies: 'restart', perTarget: true },
    { key: 'target', value: 'score-pad', source: 'default', editable: false, applies: 'restart', perTarget: true },
  ],
  restartNeeded: [],
};

const HOME: Access = {
  local: 'http://127.0.0.1:7777',
  home: 'https://192.168.1.20:7777',
  homeLink: `https://192.168.1.20:7777/?t=${TOKEN}`,
  fingerprint: '3F:A2:91:C4:0B:7E:D5:A8',
};

type Reply = { status: number; body: unknown };
let sent: { method: string; url: string; body?: unknown }[];
let replies: Record<string, Reply>;

/** A fetch that answers each `METHOD url` from `replies`, and keeps what each call sent. */
function serve(access: Access = HOME) {
  sent = [];
  replies = {
    'GET /api/settings': { status: 200, body: SETTINGS },
    'GET /api/access': { status: 200, body: access },
  };
  vi.stubGlobal('fetch', (url: string, init: { method: string; body?: string }) => {
    sent.push({ method: init.method, url, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    const reply = replies[`${init.method} ${url}`] ?? { status: 404, body: { error: 'no such route' } };
    return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status }));
  });
}

async function mountPage(access?: Access): Promise<VueWrapper> {
  serve(access);
  const page = mount(SettingsPage, { attachTo: document.body, global: { stubs: { RouterLink: RouterLinkStub } } });
  await flushPromises();
  return page;
}

const writes = () => sent.filter((s) => s.method !== 'GET');

beforeEach(() => {
  vi.useFakeTimers();
  setActivePinia(createPinia());
  localStorage.clear();
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('each operating setting gets a row with its field, source, when it applies and what the file says', async () => {
  const page = await mountPage();
  const rows = page.findAll('[aria-label="Operating settings"] .srow');
  expect(rows.map((r) => r.find('label').text())).toEqual(['pollSec', 'maxParallel', 'model', 'maxBudgetUsd', 'maxParallelChecks']);
  expect(rows.map((r) => (r.find('input').element as HTMLInputElement).value)).toEqual(['120', '3', 'claude-opus-5-5', '8', '1']);
  expect(rows.map((r) => r.find('.chip').text())).toEqual(['target', 'page', 'local.mjs', 'default', 'default']);
  expect(rows.map((r) => r.find('[data-applies]').text())).toEqual(['applies now', 'applies now', 'next session', 'next run', 'after restart']);
  expect(rows.map((r) => r.find('[data-file]').exists() && r.find('[data-file]').text())).toEqual([false, '· file says 2', false, false, false]);
  expect(rows[0].find('.sd').text()).toBe('How often GitHub is checked for labelled issues.');
});

test('trust rows show the factory-wide settings with where to change each, none of a target, and have no input', async () => {
  const page = await mountPage();
  const rows = page.findAll('[aria-label="Trust settings"] .lock');
  expect(rows.map((r) => r.find('.sn').text())).toEqual(['owner', 'bot', 'webPort', 'webHost']);
  expect(rows.map((r) => r.find('.v').text())).toEqual(['acme', 'not set', '4711', 'lan']);
  expect(rows.map((r) => r.find('.where').text())).toEqual(['change in local.mjs', 'change in local.mjs', 'change in local.mjs', 'change in targets/score-pad.mjs']);
  expect(page.find('[aria-label="Trust settings"]').findAll('input, textarea, select')).toHaveLength(0);
});

test('a change saves 350 ms after the last key, with the typed value as a number', async () => {
  const page = await mountPage();
  replies['PATCH /api/settings'] = { status: 200, body: SETTINGS };
  const input = page.find('#set-pollSec');
  await input.setValue('6');
  vi.advanceTimersByTime(200);
  await input.setValue('60');
  vi.advanceTimersByTime(349);
  expect(writes()).toEqual([]);
  vi.advanceTimersByTime(1);
  await flushPromises();
  expect(writes()).toEqual([{ method: 'PATCH', url: '/api/settings', body: { pollSec: 60 } }]);
});

test('leaving the field saves at once, and only once', async () => {
  const page = await mountPage();
  replies['PATCH /api/settings'] = { status: 200, body: SETTINGS };
  const input = page.find('#set-model');
  await input.setValue('claude-sonnet-5-5');
  await input.trigger('blur');
  await flushPromises();
  vi.advanceTimersByTime(1000);
  await flushPromises();
  expect(writes()).toEqual([{ method: 'PATCH', url: '/api/settings', body: { model: 'claude-sonnet-5-5' } }]);
});

test('leaving a field that did not change saves nothing', async () => {
  const page = await mountPage();
  await page.find('#set-pollSec').trigger('blur');
  await flushPromises();
  expect(writes()).toEqual([]);
});

test('the server\'s error shows under its field, which is marked invalid', async () => {
  const page = await mountPage();
  replies['PATCH /api/settings'] = { status: 400, body: { error: 'maxParallel must be a whole number of at least 1' } };
  const input = page.find('#set-maxParallel');
  await input.setValue('0');
  await input.trigger('blur');
  await flushPromises();
  expect(input.attributes('aria-invalid')).toBe('true');
  const error = page.find(`#${input.attributes('aria-describedby')}`);
  expect(error.text()).toBe('maxParallel must be a whole number of at least 1');
  expect(page.find('#set-pollSec').attributes('aria-invalid')).toBeUndefined();
  expect(page.find('#set-pollSec').attributes('aria-describedby')).toBeUndefined();
});

test('a change that then works clears the error', async () => {
  const page = await mountPage();
  replies['PATCH /api/settings'] = { status: 400, body: { error: 'maxParallel must be a whole number of at least 1' } };
  const input = page.find('#set-maxParallel');
  await input.setValue('0');
  await input.trigger('blur');
  await flushPromises();
  replies['PATCH /api/settings'] = { status: 200, body: SETTINGS };
  await input.setValue('4');
  await input.trigger('blur');
  await flushPromises();
  expect(input.attributes('aria-invalid')).toBeUndefined();
  expect(page.find('.err-t').exists()).toBe(false);
});

test('reset is offered only for a page change, and deletes it', async () => {
  const page = await mountPage();
  const reset = { ...SETTINGS, settings: SETTINGS.settings.map((s) => (s.key === 'maxParallel' ? { ...s, value: 2, source: 'target' as const } : s)) };
  replies['DELETE /api/settings/maxParallel'] = { status: 200, body: reset };
  expect(page.findAll('.srow').map((r) => r.find('button.linkbtn').exists())).toEqual([false, true, false, false, false]);
  await page.findAll('.srow')[1].find('button.linkbtn').trigger('click');
  await flushPromises();
  expect(writes()).toEqual([{ method: 'DELETE', url: '/api/settings/maxParallel' }]);
  expect((page.find('#set-maxParallel').element as HTMLInputElement).value).toBe('2');
  expect(page.findAll('.srow')[1].find('.chip').text()).toBe('target');
});

test('the access card shows both links, and the fingerprint in groups of four', async () => {
  const page = await mountPage();
  expect(page.findAll('.link .lk').map((l) => l.text())).toEqual(['http://127.0.0.1:7777', 'https://192.168.1.20:7777']);
  expect(page.findAll('.fp span:not(.faint)').map((s) => s.text())).toEqual(['3FA2', '91C4', '0B7E', 'D5A8']);
  expect(page.text()).not.toContain(TOKEN);
});

test('Copy puts the link on the clipboard', async () => {
  const copied: string[] = [];
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } });
  const page = await mountPage();
  await page.findAll('.link button')[1].trigger('click');
  expect(copied).toEqual(['https://192.168.1.20:7777']);
});

/** Shows the QR code and gives the page. */
async function withQr() {
  const page = await mountPage();
  await page.find('[data-qr-toggle]').trigger('click');
  expect(page.find('svg.qr').exists()).toBe(true);
  return page;
}

test('the QR code is drawn from the home link with the token', async () => {
  const page = await withQr();
  expect(page.find('svg.qr path').attributes('d')).toMatch(/^M\d+ \d+h1v1h-1z/);
  expect(page.find('svg.qr').attributes('aria-label')).toBe('QR code of the home-network link with the login token');
});

test('the QR code hides after 60 s', async () => {
  const page = await withQr();
  vi.advanceTimersByTime(59_000);
  await page.vm.$nextTick();
  expect(page.find('svg.qr').exists()).toBe(true);
  vi.advanceTimersByTime(1000);
  await page.vm.$nextTick();
  expect(page.find('svg.qr').exists()).toBe(false);
});

test('the QR code hides when the window loses focus', async () => {
  const page = await withQr();
  window.dispatchEvent(new Event('blur'));
  await page.vm.$nextTick();
  expect(page.find('svg.qr').exists()).toBe(false);
});

test('the QR code hides when the page is hidden', async () => {
  const page = await withQr();
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    await page.vm.$nextTick();
    expect(page.find('svg.qr').exists()).toBe(false);
  } finally {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  }
});

test('Hide QR code hides it', async () => {
  const page = await withQr();
  await page.find('[data-qr-toggle]').trigger('click');
  expect(page.find('svg.qr').exists()).toBe(false);
});

test('the token never ends up in localStorage', async () => {
  const page = await withQr();
  await page.find('#set-pollSec').trigger('blur');
  const stored = Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k)}`).join('\n');
  expect(stored).not.toContain(TOKEN);
  expect(stored).not.toContain('t=');
});

test('without the home network there is no fingerprint and no QR code', async () => {
  const page = await mountPage({ local: 'http://127.0.0.1:7777', home: null, homeLink: null, fingerprint: null });
  expect(page.findAll('.link .lk').map((l) => l.text())).toEqual(['http://127.0.0.1:7777']);
  expect(page.find('.fp').exists()).toBe(false);
  expect(page.find('[data-qr-toggle]').exists()).toBe(false);
});

test('a failed read says why', async () => {
  serve();
  replies['GET /api/settings'] = { status: 500, body: { error: 'could not read local.web.json' } };
  const page = mount(SettingsPage, { attachTo: document.body, global: { stubs: { RouterLink: RouterLinkStub } } });
  await flushPromises();
  expect(page.find('[aria-label="Operating settings"]').text()).toContain('could not read local.web.json');
});

test('the source chips, the legend, reset and the read-only chip explain themselves on hover', async () => {
  const page = await mountPage();
  const rows = page.findAll('[aria-label="Operating settings"] .srow');
  expect(rows.map((r) => r.find('.chip').attributes('title'))).toEqual([
    "Set in the target's file", 'Set on this page; the file keeps its own value underneath', "Set in local.mjs, this computer's own file",
    'The built-in default', 'The built-in default',
  ]);
  expect(page.findAll('.sec-c-h .smeta .chip').map((c) => c.attributes('title'))).toEqual([
    'The built-in default', "Set in the target's file", "Set in local.mjs, this computer's own file",
    'Set on this page; the file keeps its own value underneath',
  ]);
  expect(rows[0].find('[data-applies]').attributes('title')).toBe('When a change takes effect');
  expect(rows[1].find('[data-file]').attributes('title')).toBe("The value in the file, which this page's value covers");
  expect(rows[1].find('button.linkbtn').attributes('title')).toBe("Drop this page's value and use the file's again");
  expect(page.find('.ro').attributes('title')).toBe('These change only in the file');
});

test('Copy and the QR buttons say what they do on hover', async () => {
  const page = await mountPage();
  expect(page.findAll('.link button').map((b) => b.attributes('title'))).toEqual(['Copy the link', 'Copy the link']);
  expect(page.find('[data-qr-toggle]').attributes('title')).toBe('Show a QR code that opens this page on your phone, logged in');
  await page.find('[data-qr-toggle]').trigger('click');
  expect(page.find('[data-qr-toggle]').attributes('title')).toBe('Hide the QR code now');
});

test('the trust settings say where the settings of one repo are', async () => {
  const note = (await mountPage()).find('.trust-note');
  expect(note.text()).toContain('set per repo: see Repos.');
  expect(note.findComponent(RouterLinkStub).props('to')).toBe('/repos');
});

test('with --local the model, which the page may not change then, is still shown', async () => {
  serve();
  replies['GET /api/settings'] = { status: 200, body: { settings: [{ key: 'model', value: 'qwen', source: 'local', editable: false, applies: 'next session' }], restartNeeded: [] } };
  const page = mount(SettingsPage, { attachTo: document.body, global: { stubs: { RouterLink: RouterLinkStub } } });
  await flushPromises();
  expect(page.findAll('[aria-label="Trust settings"] .lock .sn').map((s) => s.text())).toEqual(['model']);
});
