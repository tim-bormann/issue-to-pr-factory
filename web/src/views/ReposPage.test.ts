import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { makeInbox, makeQueued, makeReady, makeSetup, makeStopped } from '../components/inbox/fixtures';
import { makeRun } from '../components/live/fixtures';
import { createAppRouter } from '../router';
import { useCockpitStore } from '../stores/cockpit';
import { useInboxStore } from '../stores/inbox';
import type { TargetInfo } from '../types';
import ReposPage from './ReposPage.vue';

const WEB = { target: 'web', repo: 'acme/web' };
const info = (over: Partial<TargetInfo>): TargetInfo => ({ ...WEB, baseBranch: 'main', state: 'running', error: null, warnings: [], settings: [], ...over });
const TARGETS = [
  info({
    warnings: ['setup runs with the full network'],
    settings: [
      { key: 'maxTries', value: 3, source: 'config' }, { key: 'setup', value: [['npm', ['ci']]], source: 'target' },
      { key: 'setupHosts', value: null, source: 'config' }, { key: 'autoMerge', value: true, source: 'local' },
    ],
  }),
  info({ target: 'api', repo: 'acme/api', baseBranch: 'dev', state: 'halted', error: 'git fetch failed' }),
  info({ target: 'docs', repo: null, baseBranch: null, state: 'left out', error: 'repo and baseBranch are required' }),
  info({ target: 'idle', state: 'left out' }),
  info({ target: 'old', state: 'paused' }),
];

async function mountPage(status = 200) {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify(status === 200 ? { targets: TARGETS } : { error: 'broken' }), { status })));
  const pinia = createPinia();
  setActivePinia(pinia);
  const router = createAppRouter(createMemoryHistory());
  await router.push('/repos');
  const page = mount(ReposPage, { global: { plugins: [pinia, router] } });
  await flushPromises();
  useCockpitStore().receive({
    repo: '2 repos', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [makeRun({ ...WEB, issue: 1 }), makeRun({ target: 'api', issue: 1 })],
  });
  useInboxStore().inbox = makeInbox({
    stopped: [makeStopped({ ...WEB, number: 2 })], setup: [makeSetup({ ...WEB, number: 3 })], ready: [makeReady(4, WEB)],
    queued: [makeQueued(5, WEB), makeQueued(6, { target: 'api' })],
  });
  await page.vm.$nextTick();
  return page;
}

afterEach(() => vi.unstubAllGlobals());

test('a row per target shows its state, name, repo, base branch and counts', async () => {
  const page = await mountPage();
  const rows = page.findAll('[data-target]');
  expect(rows.map((r) => ['.pill', '[data-name]', '[data-repo]', '[data-counts]'].map((s) => r.find(s).text()))).toEqual([
    ['running', 'web', 'acme/web · main', '1 running · 1 queued · 2 stopped'],
    ['halted', 'api', 'acme/api · dev', '1 running · 1 queued · 0 stopped'],
    ['left out', 'docs', 'settings not read', '0 running · 0 queued · 0 stopped'],
    ['left out', 'idle', 'acme/web · main', '0 running · 0 queued · 0 stopped'],
    ['paused', 'old', 'acme/web · main', '0 running · 0 queued · 0 stopped'],
  ]);
  expect(page.find('.head').text()).toBe('Repos5 targets · 1 paused · one factory serves them all');
});

test('a row says why its target does not run', async () => {
  const page = await mountPage();
  expect(page.findAll('[data-target]').map((r) => (r.find('[data-note]').exists() ? r.find('[data-note]').text() : null))).toEqual([
    null,
    'git fetch failed. Its running issues were parked; the other repos go on. It starts again with the factory.',
    'repo and baseBranch are required. The other repos go on; it starts again with the factory.',
    'Not named when the factory started. npm start -- idle serves it.',
    'Paused in local.mjs. npm start -- old serves it anyway.',
  ]);
  expect(page.find('[data-target=api]').classes()).toContain('halted');
});

test('the chevron opens the warnings and the shown-only settings, and closes them again', async () => {
  const page = await mountPage();
  const web = page.find('[data-target=web]');
  const button = web.find('button.rp-row');
  expect(button.text()).toContain('1 warning');
  expect(button.attributes('aria-expanded')).toBe('false');
  expect(web.find('dl').exists()).toBe(false);
  await button.trigger('click');
  expect(button.attributes('aria-expanded')).toBe('true');
  expect(web.find('[data-more]').text()).toContain('setup runs with the full network');
  expect(web.findAll('dt').map((d) => d.text())).toEqual(['setup', 'setupHosts', 'autoMerge', 'maxTries']);
  expect(web.findAll('dd').map((d) => d.text())).toEqual(['npm ci', '⚠ not set — setup has the full network', 'on', '3']);
  expect(web.find('[data-where]').text()).toBe('shown only · change in targets/web.mjs or local.mjs');
  expect(web.findAll('input, select, textarea')).toHaveLength(0);
  await button.trigger('click');
  expect(web.find('dl').exists()).toBe(false);
});

test('a failed read says why', async () => {
  expect((await mountPage(500)).find('[role=alert]').text()).toContain('broken');
});

test('before the inbox is read, the queued and stopped counts are not known', async () => {
  const page = await mountPage();
  useInboxStore().inbox = null;
  await page.vm.$nextTick();
  expect(page.find('[data-target=web] [data-counts]').text()).toBe('1 running · — queued · — stopped');
});
