import { computed, type ComputedRef } from 'vue';
import { useCockpitStore } from '../stores/cockpit';
import { useInboxStore } from '../stores/inbox';
import { useReposStore } from '../stores/repos';
import type { Item } from '../model/inbox';
import type { Queued, Run } from '../types';

/**
 * What the repo filter keeps of the inbox and the running runs. Call it in a component's setup.
 * @returns the items that wait, their count, the queued items and the running runs, oldest first, of the chosen target;
 *   all of them while no target is chosen
 */
export function useShownInbox(): { items: ComputedRef<Item[]>; count: ComputedRef<number>; queued: ComputedRef<Queued[]>; running: ComputedRef<Run[]> } {
  const inbox = useInboxStore();
  const cockpit = useCockpitStore();
  const repos = useReposStore();
  const items = computed(() => inbox.items.filter((e) => repos.shows(e.item.target)));
  return {
    items,
    count: computed(() => items.value.length),
    queued: computed(() => inbox.queued.filter((q) => repos.shows(q.target))),
    running: computed(() => cockpit.runningOldestFirst.filter((r) => repos.shows(r.target))),
  };
}
