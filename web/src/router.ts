// The page's screens. A route with `meta.nav` shows in the rail's links and the phone's tabs.
import { createRouter, createWebHashHistory, type Router, type RouterHistory, type RouteRecordRaw } from 'vue-router';
import type { IconName } from './components/base/icons';
import HistoryPage from './views/HistoryPage.vue';
import HistoryRun from './views/HistoryRun.vue';
import InboxPage from './views/InboxPage.vue';
import LiveView from './views/LiveView.vue';
import OldUrl from './views/OldUrl.vue';
import ReposPage from './views/ReposPage.vue';
import RunView from './views/RunView.vue';
import SettingsPage from './views/SettingsPage.vue';
import StatsPage from './views/StatsPage.vue';

declare module 'vue-router' {
  interface RouteMeta {
    /** The route's link in the navigation; `railOnly` leaves it out of the phone's tabs. */
    nav?: { label: string; icon: IconName; railOnly?: boolean };
    /** The name of the route whose link this route marks as current, when it has no link of its own. */
    navAs?: string;
  }
}

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/live' },
  { path: '/live', name: 'live', component: LiveView, meta: { nav: { label: 'Live', icon: 'live' } } },
  { path: '/run/:issue', name: 'old-run', component: OldUrl, meta: { navAs: 'live' } },
  { path: '/run/:target/:issue', name: 'run', component: RunView, meta: { navAs: 'live' } },
  { path: '/inbox', name: 'inbox', component: InboxPage, meta: { nav: { label: 'Inbox', icon: 'inbox' } } },
  { path: '/history', name: 'history', component: HistoryPage, meta: { nav: { label: 'History', icon: 'history' } } },
  { path: '/history/:issue', name: 'old-history', component: OldUrl, meta: { navAs: 'history' } },
  { path: '/history/:target/:issue', name: 'history-run', component: HistoryRun, meta: { navAs: 'history' } },
  { path: '/stats', name: 'stats', component: StatsPage, meta: { nav: { label: 'Stats', icon: 'stats' } } },
  { path: '/repos', name: 'repos', component: ReposPage, meta: { nav: { label: 'Repos', icon: 'factory', railOnly: true } } },
  { path: '/settings', name: 'settings', component: SettingsPage, meta: { nav: { label: 'Settings', icon: 'settings' } } },
  // A mistyped address goes to Live instead of an empty page.
  { path: '/:unknown(.*)*', redirect: '/live' },
];

/**
 * Whether the Settings page exists, so links to it (the home network) show only once it does.
 * @param router the page's router
 * @returns true when `/settings` matches a route
 */
export function hasSettings(router: Router): boolean {
  return router.resolve('/settings').matched.length > 0;
}

/**
 * The page's router.
 * @param history hash history by default; tests pass a memory history
 * @returns the router, not yet installed
 */
export function createAppRouter(history: RouterHistory = createWebHashHistory()): Router {
  return createRouter({ history, routes });
}
