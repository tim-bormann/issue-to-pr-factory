import { defineStore } from 'pinia';
import { computed, hasInjectionContext, inject } from 'vue';
import { routeLocationKey } from 'vue-router';
import { call, pathOf } from '../api';
import { repoIn } from '../composables/useRepoLink';
import type { CockpitApi, TargetInfo } from '../types';
import { useCockpitStore } from './cockpit';
import { type Reader, useReadsStore } from './reads';

type Told = CockpitApi['GET /api/targets']['answer'];

/** The least time between two reads that follow the live state, in milliseconds. */
const EVERY = 2_000;

/** The targets' key in the reads store. */
const KEY = pathOf('GET /api/targets', {});
const readTargets: Reader<Told> = () => call('GET /api/targets', {});

/**
 * The factory's targets, and the one the page is narrowed to with `?repo=<target>`. Every view reads the filter here.
 * The filter and the repo tags are there only while the factory serves more than one target.
 */
export const useReposStore = defineStore('repos', () => {
  const route = hasInjectionContext() ? inject(routeLocationKey, undefined) : undefined;
  const cockpit = useCockpitStore();
  const reads = useReadsStore();
  reads.watch(KEY, readTargets);

  /** The names of the targets the factory serves. */
  const served = computed(() => (cockpit.state?.targets ?? []).map((t) => t.target));
  const several = computed(() => served.value.length > 1);
  const asked = computed(() => repoIn(route?.query));
  /** The target the views are narrowed to, or null for all of them. */
  const only = computed(() => (several.value ? asked.value ?? null : null));
  /** The URL asks for a target, but no state came yet, so nobody knows whether the filter holds. */
  const pending = computed(() => asked.value !== undefined && cockpit.state === null);
  /** The chosen target is one the factory does not serve now. */
  const notServed = computed(() => only.value !== null && !served.value.includes(only.value));

  /** Every target, served or not, or null before the first read. */
  const list = computed<TargetInfo[] | null>(() => (reads.entries[KEY]?.data as Told | null | undefined)?.targets ?? null);
  /** Why the last read failed, or null. */
  const error = computed(() => reads.entries[KEY]?.error ?? null);
  /** The names of the targets that a fatal error halted. */
  const halted = computed(() => (list.value ?? []).filter((t) => t.state === 'halted').map((t) => t.target));

  /**
   * Whether the filter lets an item of a target through.
   * @param target the item's target; an item that names none shows only without a filter
   */
  const shows = (target: string | undefined) => only.value === null || target === only.value;

  /**
   * The path of a run's page or of an issue's history.
   * @param page which of the two
   * @param issue the issue
   * @param target its target
   * @returns the path with the target; without it when the state does not name that target as served
   */
  const pathTo = (page: 'run' | 'history', issue: number, target?: string) =>
    (target !== undefined && served.value.includes(target) ? `/${page}/${encodeURIComponent(target)}/${issue}` : `/${page}/${issue}`);

  /** Reads the targets now. A failure keeps the last ones and sets `error`. */
  const load = () => reads.read(KEY, readTargets);
  /** Reads the targets again, at most every 2 s. */
  const refresh = () => reads.invalidate([KEY], { every: EVERY });

  return { served, several, only, pending, notServed, list, error, halted, shows, pathTo, load, refresh };
});
