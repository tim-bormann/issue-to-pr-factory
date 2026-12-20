import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { call, pathOf } from '../api';
import { useToasts } from '../composables/useToasts';
import { backlogOf, itemsOf } from '../model/inbox';
import type { Inbox, Queued } from '../types';
import { useCockpitStore } from './cockpit';
import { emptyEntry, type Reader, useReadsStore } from './reads';

/** An inbox item's key: its target and number, so #12 in two targets is two items. */
export const itemKey = (i: { target: string; number: number }): string => `${i.target}#${i.number}`;

/** The least time between two loads that follow the live state, in milliseconds. */
const EVERY = 10_000;

/** The inbox's key in the reads store. */
const KEY = pathOf('GET /api/inbox', {});
const readInbox: Reader<Inbox> = () => call('GET /api/inbox', {});

/**
 * What waits for the owner (`/api/inbox`, kept in the reads store), and the actions on it. The inbox page loads it, and
 * so does every poll and every run that starts or ends, at most every 10 s; an action loads it again. It is always
 * read again: the tab's title and icon count it on every page.
 */
export const useInboxStore = defineStore('inbox', () => {
  const reads = useReadsStore();
  reads.watch(KEY, readInbox);
  const entry = computed(() => reads.entries[KEY]);
  /** The last inbox read, or null before one came; setting it keeps it as if read. */
  const inbox = computed({
    get: () => (entry.value?.data ?? null) as Inbox | null,
    set: (data: Inbox | null) => reads.put(KEY, data),
  });
  /** Why the last read failed, or null. */
  const error = computed({
    get: () => entry.value?.error ?? null,
    set: (e: string | null) => {
      reads.entries[KEY] = { ...(reads.entries[KEY] ?? emptyEntry()), error: e };
    },
  });
  /** The items with an action under way, by itemKey. */
  const busy = ref<string[]>([]);
  /** The items whose answer form is open, by itemKey, so a compact card on Live can open it on the inbox page. */
  const answering = ref<string[]>([]);
  const items = computed(() => itemsOf(inbox.value));
  /** The issues kept for later: not in `items` or `count`, since they do not wait for the owner. */
  const backlog = computed(() => backlogOf(inbox.value));
  const count = computed(() => items.value.length);
  const cockpit = useCockpitStore();
  /**
   * What the factory takes next, in its order: not in `count`, since it does not wait for the owner. The inbox can be up
   * to 15 s old, so an item whose slot runs now in its target is left out: a pull request waits while its issue runs.
   */
  const queued = computed(() => {
    // A run whose lines name no target counts for every one.
    const runs = (q: Queued) => cockpit.running.some((r) => r.issue === q.slot && (r.target ?? q.target) === q.target);
    return (inbox.value?.queued ?? []).filter((q) => !runs(q));
  });
  /**
   * The queued item an issue runs as, when the issue is queued again: after the owner answered its stop, say.
   * @param issue the issue
   * @param target its target; left out, any
   * @returns undefined when it is not queued, or the inbox is not read
   */
  const queuedAs = (issue: number, target?: string) =>
    queued.value.find((q) => q.slot === issue && (target ?? q.target) === q.target);
  /** The inbox could not be read and none was read before, so nobody knows what waits. */
  const unread = computed(() => error.value !== null && inbox.value === null);
  /** The first read has not answered yet, so nobody knows yet what waits. */
  const loading = computed(() => error.value === null && inbox.value === null);
  const { toast } = useToasts();

  /** Reads the inbox now. A failure keeps the last inbox and sets `error`. Only the last started read's answer counts. */
  function load() {
    return reads.read(KEY, readInbox);
  }

  /** Reads the inbox at most every 10 s: asked sooner, it reads once when the 10 s are up. */
  function refresh() {
    reads.invalidate([KEY], { every: EVERY });
  }

  /**
   * Runs one action on an item, unless one is under way on it, then shows its outcome as a toast and loads the inbox again.
   * @param item the item: its target and number
   * @param action the API call, like `() => call('POST /api/items/:target/:n/retry', { target, n }, {})`
   * @param done the toast's text when it worked
   * @returns whether the action ran and worked
   */
  async function act(item: { target: string; number: number }, action: () => Promise<{ ok: true } | { ok: false; error: string }>,
    done: string): Promise<boolean> {
    const key = itemKey(item);
    if (busy.value.includes(key)) return false;
    busy.value = [...busy.value, key];
    const r = await action();
    busy.value = busy.value.filter((b) => b !== key);
    if (r.ok) toast({ text: done, icon: 'check', tone: 'done' });
    else toast({ text: r.error, icon: 'warn', tone: 'fail' });
    await load();
    return r.ok;
  }

  return { inbox, error, unread, loading, busy, answering, items, backlog, queued, queuedAs, count, load, refresh, act };
});
