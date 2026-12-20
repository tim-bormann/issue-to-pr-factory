import { expect, test } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createAppRouter, hasSettings } from './router';
import HistoryPage from './views/HistoryPage.vue';
import HistoryRun from './views/HistoryRun.vue';
import InboxPage from './views/InboxPage.vue';
import LiveView from './views/LiveView.vue';
import ReposPage from './views/ReposPage.vue';
import RunView from './views/RunView.vue';
import SettingsPage from './views/SettingsPage.vue';
import StatsPage from './views/StatsPage.vue';

test('/ goes to /live', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/');
  expect(router.currentRoute.value.path).toBe('/live');
});

test('/run/score-pad/13 is a run page with its target and issue', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/run/score-pad/13');
  expect(router.currentRoute.value.name).toBe('run');
  expect(router.currentRoute.value.params).toEqual({ target: 'score-pad', issue: '13' });
});

test('Live, Inbox, History, Stats, Repos and Settings are in the navigation, the run page is not', () => {
  const router = createAppRouter(createMemoryHistory());
  expect(router.options.routes.filter((r) => r.meta?.nav).map((r) => r.meta?.nav)).toEqual([
    { label: 'Live', icon: 'live' }, { label: 'Inbox', icon: 'inbox' }, { label: 'History', icon: 'history' },
    { label: 'Stats', icon: 'stats' }, { label: 'Repos', icon: 'factory', railOnly: true }, { label: 'Settings', icon: 'settings' },
  ]);
});

test('/stats shows the stats, with the stats icon in the navigation', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/stats');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(StatsPage);
  expect(router.currentRoute.value.meta.nav).toEqual({ label: 'Stats', icon: 'stats' });
});

test('/settings shows the Settings page', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/settings');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(SettingsPage);
});

test('hasSettings is true only once the settings route exists', () => {
  const Empty = { template: '<div />' };
  expect(hasSettings(createRouter({ history: createMemoryHistory(), routes: [{ path: '/live', component: Empty }] }))).toBe(false);
  expect(hasSettings(createAppRouter(createMemoryHistory()))).toBe(true);
  const withSettings = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settings', component: Empty }] });
  expect(hasSettings(withSettings)).toBe(true);
});

test('/live shows Live, which picks its layout', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/live?run=13');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(LiveView);
});

test('/run/score-pad/13 shows the run, which picks its layout', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/run/score-pad/13');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(RunView);
});

test('/history shows the History list, with the history icon in the navigation', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/history');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(HistoryPage);
  expect(router.currentRoute.value.meta.nav).toEqual({ label: 'History', icon: 'history' });
});

test('/history/score-pad/409 shows one run of the issue, has no link of its own and marks History', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/history/score-pad/409?run=2');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(HistoryRun);
  expect(router.currentRoute.value.params).toEqual({ target: 'score-pad', issue: '409' });
  expect(router.currentRoute.value.meta.nav).toBeUndefined();
  expect(router.currentRoute.value.meta.navAs).toBe('history');
});

test('/inbox shows the inbox, with the inbox icon in the navigation', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(InboxPage);
  expect(router.currentRoute.value.meta.nav).toEqual({ label: 'Inbox', icon: 'inbox' });
});

test('an unknown address goes to /live', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/no/such/page');
  expect(router.currentRoute.value.path).toBe('/live');
});

test('/repos shows the Repos page', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/repos');
  expect(router.currentRoute.value.matched[0].components?.default).toBe(ReposPage);
});

// What an old URL opens depends on the factory's data: repos.test.ts follows them on the whole page.
test('the old URLs without a target still have a page, under the link of their screen', async () => {
  const router = createAppRouter(createMemoryHistory());
  for (const [path, navAs] of [['/run/13', 'live'], ['/history/409', 'history']]) {
    await router.push(path);
    expect([router.currentRoute.value.path, router.currentRoute.value.meta.navAs]).toEqual([path, navAs]);
  }
});
