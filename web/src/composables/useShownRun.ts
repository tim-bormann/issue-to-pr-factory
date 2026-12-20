import { computed, type ComputedRef } from 'vue';
import { type RouteLocationNormalizedLoaded, useRoute } from 'vue-router';
import { useCockpitStore } from '../stores/cockpit';
import { useReposStore } from '../stores/repos';
import type { Run } from '../types';

/**
 * The run a run page is asked for.
 * @param route the current route
 * @returns its issue, and its target when the URL names one; null on any other page
 */
export function askedRun(route: RouteLocationNormalizedLoaded): { issue: number; target: string | undefined } | null {
  if (route.name !== 'run' && route.name !== 'old-run') return null;
  const { issue, target } = route.params as { issue: string; target?: string };
  return { issue: Number(issue), target };
}

/**
 * The run Live shows: the one picked with `?run=<n>` (and `?target=`, when several are served) or the oldest running
 * one, as the rail lists them first, among those the repo filter keeps; on `/run/<target>/<n>` only that run, running or ended, while the state holds it.
 * Call it in a component's setup.
 * @returns the shown run, undefined when nothing runs or the state does not hold run n
 */
export function useShownRun(): ComputedRef<Run | undefined> {
  const store = useCockpitStore();
  const repos = useReposStore();
  const route = useRoute();
  return computed(() => {
    // On a run page the page shows that run or nothing, never another run under its URL.
    // An ended run keeps its details there, so the owner sees how it ended.
    const asked = askedRun(route);
    const is = (r: Run, issue: number, target: unknown) => r.issue === issue && (target === undefined || r.target === target);
    if (asked) return store.state?.runs.find((r) => is(r, asked.issue, asked.target));
    const running = store.runningOldestFirst.filter((r) => repos.shows(r.target));
    return running.find((r) => is(r, Number(route.query.run), route.query.target)) ?? running[0];
  });
}
