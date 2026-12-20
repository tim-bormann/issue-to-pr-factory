// The page with several targets: the repo tag on every item, the repo filter across the views, and the links between them.
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, type Router } from 'vue-router';
import App from './App.vue';
import { makeInbox, makeQueued, makeReady, makeSetup, makeStopped } from './components/inbox/fixtures';
import { makeRun } from './components/live/fixtures';
import { makeStats } from './components/stats/fixtures';
import { createAppRouter } from './router';
import { useCockpitStore } from './stores/cockpit';
import type { CockpitState, HistoryIssue, TargetInfo } from './types';

const WEB = { target: 'web', repo: 'acme/web' };
const API = { target: 'api', repo: 'acme/api' };
const info = (over: Partial<TargetInfo>): TargetInfo => ({ ...WEB, baseBranch: 'main', state: 'running', error: null, warnings: [], settings: [], ...over });
const INFOS = [info(WEB), info(API), info({ target: 'old', repo: 'acme/old', state: 'paused' })];

const RUNS = [
  makeRun({ ...WEB, issue: 12, title: 'Web twelve', startedAt: 1 }), makeRun({ ...API, issue: 12, title: 'Api twelve', startedAt: 2 }),
  makeRun({ ...WEB, issue: 3, title: 'Web done', status: 'done', endedAt: 5 }), makeRun({ ...API, issue: 4, title: 'Api done', status: 'done', endedAt: 4 }),
];
const INBOX = makeInbox({
  stopped: [makeStopped({ ...WEB, number: 21, title: 'Web stop' }), makeStopped({ ...API, number: 22, title: 'Api stop' })],
  setup: [makeSetup({ ...API, number: 21, title: 'Api setup' })],
  ready: [makeReady(23, { ...WEB, title: 'Web ready' })],
  queued: [makeQueued(12, { ...WEB, title: 'Runs now' }), makeQueued(31, { ...WEB, title: 'Web queued' }), makeQueued(32, { ...API, title: 'Api queued' })],
  open: { web: [21], api: [22] },
});
const usage = { turns: 0, durationMs: 0, costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, models: [], denials: 0, reason: undefined };
const past = (t: typeof WEB, issue: number) => ({
  ...t, issue, index: 1, title: `${t.target} ${issue}`, startedAt: 1, endedAt: 2, nextAt: null, stage: 'implement', limited: false,
  outcome: { kind: 'pushed' }, usage, sessionCount: 1, stepCount: 1,
});
const ONE: HistoryIssue = {
  issue: 41, title: 'One past run', pullRequest: null,
  runs: [{
    issue: 41, index: 1, startedAt: 1, endedAt: 2, nextAt: null, stage: 'implement', limited: false, outcome: { kind: 'pushed' }, text: null,
    detail: null, more: null, usage, steps: [], sessions: [], waits: [],
  }],
};

let asked: string[];
let infos: TargetInfo[];
let router: Router;

// A matchMedia for a window this many pixels wide.
function width(px: number) {
  vi.stubGlobal('matchMedia', (media: string) => {
    const max = /max-width:\s*([\d.]+)px/.exec(media);
    const min = /min-width:\s*([\d.]+)px/.exec(media);
    return { media, matches: (!max || px <= Number(max[1])) && (!min || px >= Number(min[1])), addEventListener() {}, removeEventListener() {} };
  });
}

function answer(path: string): unknown {
  if (path === '/api/inbox') return INBOX;
  if (path === '/api/targets') return { targets: infos };
  if (path === '/api/history') return { runs: [past(WEB, 41), past(API, 41), past(WEB, 42)], failed: [] };
  if (path.startsWith('/api/history/')) return ONE;
  if (path === '/api/stats') return makeStats();
  if (path === '/api/settings') return { settings: [], restartNeeded: [] };
  return undefined;
}

async function settle() {
  for (let i = 0; i < 4; i += 1) await flushPromises();
}

/** The whole page at a path, as after a reload: the factory serves `targets`. */
async function open(path: string, targets = [WEB, API], over: Partial<CockpitState> = {}): Promise<VueWrapper> {
  const pinia = createPinia();
  setActivePinia(pinia);
  router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const app = mount(App, { global: { plugins: [pinia, router] }, attachTo: document.body });
  useCockpitStore().receive({
    repo: '2 repos', targets, phase: 'running', warnings: [], warningTargets: [], poll: null, nextCheckAt: null, runs: RUNS, ...over,
  });
  await settle();
  return app;
}
async function go(path: string) {
  await router.push(path);
  await settle();
}
const at = () => router.currentRoute.value.fullPath;
const texts = (app: VueWrapper, selector: string) => app.findAll(selector).map((t) => t.text());
const statsAsked = () => asked.filter((a) => a.startsWith('/api/stats'));

beforeEach(() => {
  asked = [];
  infos = INFOS;
  width(1440);
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    const body = answer(new URL(url, 'http://x').pathname);
    return Promise.resolve(new Response(JSON.stringify(body ?? { error: 'no' }), { status: body ? 200 : 404 }));
  });
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

test('with two targets every item shows its target', async () => {
  let app = await open('/live');
  for (const section of ['running', 'queued', 'finished']) expect(texts(app, `[data-section=${section}] .repo`), section).toEqual(['web', 'api']);
  expect(texts(app, '.title-row .repo')).toEqual(['web']);
  await go('/inbox');
  expect(texts(app, 'main .ic-h .repo').sort()).toEqual(['api', 'api', 'web', 'web']);
  await go('/history');
  expect(texts(app, 'tbody .repo')).toEqual(['web', 'api', 'web']);
  await go('/history/api/41');
  expect(texts(app, 'main .head .repo')).toEqual(['api']);
  expect(app.find('.crumb').text()).toContain('api');
  app.unmount();
  width(2560);
  app = await open('/live');
  expect(texts(app, 'main .runs .repo')).toEqual(['web', 'api']);
  app.unmount();
  width(390);
  app = await open('/live');
  expect(texts(app, 'main a.pcard .repo')).toEqual(['web', 'api']);
  await go('/run/api/12');
  expect(texts(app, 'main .head .repo')).toEqual(['api']);
});

test('in the rail the repo is on the second line, before the stage', async () => {
  const app = await open('/live');
  expect(app.find('[data-section=running] .rr-t .repo').exists()).toBe(false);
  expect(app.find('[data-section=running] .rr-meta').text()).toMatch(/^web\s*implement/);
});

test('with one target no item shows it, there is no filter, and ?repo= filters nothing', async () => {
  const app = await open('/live?repo=api', [WEB]);
  expect(texts(app, '[data-section=running] .rr-title')).toEqual(['Web twelve', 'Api twelve']);
  for (const path of ['/live', '/inbox', '/history?repo=api', '/history/web/41', '/stats?repo=api']) {
    await go(path);
    expect(app.findAll('.repo'), path).toEqual([]);
    expect(app.find('.rpick').exists(), path).toBe(false);
  }
  expect(statsAsked()).toEqual(['/api/stats?days=30']);
});

test('a number that runs in one target stays queued in another', async () => {
  const app = await open('/live', undefined, { runs: [RUNS[1]] });
  expect(texts(app, '[data-section=queued] .rr-title')).toEqual(['Runs now', 'Web queued', 'Api queued']);
});

test('the filter narrows Live, Inbox, History and Stats, and holds from one view to another', async () => {
  const app = await open('/live?repo=api');
  expect(texts(app, '[data-section=running] .rr-title')).toEqual(['Api twelve']);
  expect(texts(app, '[data-section=queued] .rr-title')).toEqual(['Api queued']);
  expect(texts(app, '[data-section=finished] .rr-title')).toEqual(['Api done']);
  expect(app.find('main h1').text()).toBe('Api twelve');
  const click = async (label: string) => {
    await app.findAll('.nav a').find((a) => a.text().startsWith(label))?.trigger('click');
    await settle();
  };
  await click('Inbox');
  expect(texts(app, 'main .ic-title').sort()).toEqual(['Api setup', 'Api stop']);
  expect(app.find('main .head').text()).toContain('2 wait for you');
  await click('History');
  expect(texts(app, 'tbody .ti a')).toEqual(['api 41']);
  expect(app.find('main .head').text()).toContain('1 runs');
  await click('Stats');
  expect(statsAsked()).toEqual(['/api/stats?days=30&target=api']);
  expect(app.find('main').text()).toContain('Showing api only');
  // Pages without the filter keep it for the next view.
  await click('Settings');
  await click('Live');
  expect(at()).toBe('/live?repo=api');
});

test('the filter holds through a run page and back', async () => {
  const app = await open('/history?repo=api');
  await app.find('tbody .ti a').trigger('click');
  await settle();
  expect(at()).toBe('/history/api/41?run=1&repo=api');
  await app.find('.crumb a').trigger('click');
  await settle();
  expect(at()).toBe('/history?repo=api');
});

test('a filtered view says so, and Show all repos shows everything', async () => {
  const app = await open('/inbox?repo=api');
  expect(app.find('[data-filter-note]').text()).toBe('Showing api only · Show all repos');
  await app.find('[data-filter-note] button').trigger('click');
  await settle();
  expect(at()).toBe('/inbox');
  expect(app.find('[data-filter-note]').exists()).toBe(false);
  expect(app.findAll('main .ic-title')).toHaveLength(4);
});

test.each([3840, 390])('at %i px Live narrows its runs and what waits too', async (px) => {
  width(px);
  const app = await open('/live?repo=web');
  expect(app.findAll('main .runs article, main a.pcard')).toHaveLength(1);
  expect(texts(app, 'main [aria-label="Waits for you"] .ic-title').sort()).toEqual(['Web ready', 'Web stop']);
  expect(app.find('[data-filter-note]').exists()).toBe(true);
  expect(statsAsked()).toEqual(px === 3840 ? ['/api/stats?days=30&target=web'] : []);
});

test('a target that is not served has no stats: the page says so and asks for none', async () => {
  const app = await open('/stats?repo=old');
  expect(statsAsked()).toEqual([]);
  expect(app.find('main').text()).toContain('The factory does not serve old now, so it has no stats.');
});

test('the rail picks the run of its own target when both run the same number', async () => {
  const app = await open('/live');
  await app.findAll('[data-section=running] a.rrow')[1].trigger('click');
  await settle();
  expect(app.find('main h1').text()).toBe('Api twelve');
  expect(app.findAll('[data-section=running] a.rrow').map((a) => a.classes('active'))).toEqual([false, true]);
});

test('/run/<target>/<issue> shows the run of that target', async () => {
  const app = await open('/run/api/12');
  expect(app.find('main h1').text()).toBe('Api twelve');
  await go('/run/web/12');
  expect(app.find('main h1').text()).toBe('Web twelve');
});

test('/run/<target>/<issue> for an issue that is not running links to the history of that target', async () => {
  const app = await open('/run/api/99');
  expect(app.find('main .empty b').text()).toBe('#99 is not running.');
  const history = app.find('main .empty a');
  expect(history.text()).toBe('See its history');
  expect(history.attributes('href')).toBe('/history/api/99');
});

test('an old run URL opens the run only one target has, and goes to Live otherwise', async () => {
  const app = await open('/run/4');
  expect(at()).toBe('/run/api/4');
  expect(app.find('main h1').text()).toBe('Api done');
  for (const path of ['/run/12', '/run/99']) {
    await go(path);
    expect(at(), path).toBe('/live');
  }
});

test('an old history URL opens the run only one target has, and goes to History otherwise', async () => {
  const app = await open('/history/42?run=1');
  expect(at()).toBe('/history/web/42?run=1');
  expect(app.find('main h1').text()).toBe('One past run');
  for (const path of ['/history/41', '/history/99']) {
    await go(path);
    expect(at(), path).toBe('/history');
  }
});

test('with one target an old URL opens its run without reading the history list', async () => {
  await open('/history/77', [WEB]);
  expect(at()).toBe('/history/web/77');
  expect(asked).not.toContain('/api/history');
  await go('/run/77');
  expect(at()).toBe('/run/web/77');
});

test('the picker lists every target with its counts, and chooses one', async () => {
  const app = await open('/live');
  const pick = app.find('button.rpick');
  expect(pick.text()).toBe('All repos ▾');
  await pick.trigger('click');
  expect(app.findAll('.rpop [role=option]').map((o) => [o.find('.mono').text(), o.find('.n').text()])).toEqual([
    ['All repos', '2 running · 4 waiting'], ['web', '1 running · 2 waiting'], ['api', '1 running · 2 waiting'], ['old', 'paused'],
  ]);
  expect(app.find('.rpop a').text()).toBe('Repos page →');
  await app.findAll('.rpop [role=option]')[2].trigger('click');
  await settle();
  expect(at()).toBe('/live?repo=api');
  expect(app.find('.rpop').exists()).toBe(false);
  expect(pick.text()).toBe('api ▾');
  expect(pick.classes()).toContain('set');
});

test('the picker closes on Escape and on a click outside', async () => {
  const app = await open('/live');
  await app.find('button.rpick').trigger('click');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await settle();
  expect(app.find('.rpop').exists()).toBe(false);
  await app.find('button.rpick').trigger('click');
  expect(app.find('.rpop').exists()).toBe(true);
  await app.find('main').trigger('click');
  expect(app.find('.rpop').exists()).toBe(false);
});

test('on a phone the filter is a sheet with a scrim, Repos has no tab, and its page has a way back', async () => {
  width(390);
  const app = await open('/live?repo=web');
  await app.find('.top button.rpick').trigger('click');
  expect(app.find('.scrim').exists()).toBe(true);
  await app.find('.rpop a').trigger('click');
  await settle();
  expect(at()).toBe('/repos?repo=web');
  expect(texts(app, '.tabs a').map((t) => t.replace(/\d+$/, ''))).toEqual(['Live', 'Inbox', 'History', 'Stats', 'Settings']);
  expect(app.findAll('main a').find((a) => a.text() === 'Back')?.attributes('href')).toBe('/live?repo=web');
});

test('the Repos nav item counts the targets and the paused ones', async () => {
  const app = await open('/live');
  expect(texts(app, '.nav a').find((t) => t.startsWith('Repos'))).toBe('Repos3 · 1 paused');
});

test('a halted target shows in the status bar once the factory warns of it', async () => {
  const app = await open('/live');
  expect(app.find('[data-halted]').exists()).toBe(false);
  infos = [INFOS[0], info({ ...API, state: 'halted', error: 'git fetch failed' })];
  const store = useCockpitStore();
  store.receive({ ...store.state!, warnings: ['target api halted'], warningTargets: [null] });
  await vi.waitFor(() => expect(app.find('[data-halted]').text()).toBe('api halted'), { timeout: 3000 });
  expect(app.find('[data-halted]').attributes('href')).toBe('/repos');
});

test('the warnings show their target', async () => {
  const app = await open('/live', undefined, { warnings: ['setup has the full network'], warningTargets: ['api'] });
  expect(app.find('[data-warnings]').text()).toBe('1 warning · api');
  await app.find('[data-warnings]').trigger('click');
  expect(texts(app, '[role=dialog] .repo')).toEqual(['api']);
});
