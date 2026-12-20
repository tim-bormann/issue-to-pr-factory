import { computed, type ComputedRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { IconName } from '../components/base/icons';

/** A link's hover text, by its path: what the page holds. */
const HINTS: Record<string, string> = {
  '/live': 'Runs going now',
  '/inbox': 'What waits for you',
  '/history': 'Past runs, by issue',
  '/stats': 'Pull requests and cost over time',
  '/repos': 'The targets the factory knows, and their settings',
  '/settings': 'The factory\'s settings and how to reach the cockpit',
};

export type NavLink = { to: string; label: string; icon: IconName; current: boolean; hint?: string; railOnly: boolean };

/**
 * The navigation's links: every route with `meta.nav`, in the router's order. A link is current on its own route,
 * and on a route whose `meta.navAs` names it.
 * @returns the links, following the current route
 */
export function useNav(): ComputedRef<NavLink[]> {
  const router = useRouter();
  const route = useRoute();
  return computed(() => {
    const here = route.meta.navAs ?? route.name;
    return router.options.routes.flatMap((r) => (r.meta?.nav
      ? [{ to: r.path, label: r.meta.nav.label, icon: r.meta.nav.icon, current: r.name !== undefined && r.name === here, hint: HINTS[r.path],
        railOnly: r.meta.nav.railOnly === true }]
      : []));
  });
}
