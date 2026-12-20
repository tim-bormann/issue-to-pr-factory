import { useCockpitStore } from '../stores/cockpit';
import { useInboxStore } from '../stores/inbox';

/** What one target, or all of them, has; null while the inbox is not read, so nobody knows. */
export type RepoCounts = { running: number; queued: number | null; waiting: number | null; stopped: number | null };

/**
 * Counts the runs and items of a target. Call it in a component's setup.
 * @returns a function from a target's name (left out: all of them) to its counts; `waiting` is all that waits for the
 *   owner, `stopped` only the runs among it that stopped
 */
export function useRepoCounts(): (target?: string) => RepoCounts {
  const cockpit = useCockpitStore();
  const inbox = useInboxStore();
  return (target) => {
    const of = (t: string | undefined) => target === undefined || t === target;
    const items = inbox.items.filter((i) => of(i.item.target));
    const known = inbox.inbox !== null;
    return {
      running: cockpit.running.filter((r) => of(r.target)).length,
      queued: known ? inbox.queued.filter((q) => of(q.target)).length : null,
      waiting: known ? items.length : null,
      stopped: known ? items.filter((i) => i.kind !== 'ready').length : null,
    };
  };
}
