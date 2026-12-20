import { defineStore } from 'pinia';
import { ref, watch as follow } from 'vue';
import { pathOf } from '../api';
import { useCockpitStore } from './cockpit';

/** What a read answered: its answer, or the status and the error (status 0 when the factory could not be reached). */
type Told<T> = { ok: true; answer: T } | { ok: false; status: number; error: string };

/** A read of one key; `fresh` asks the server to read gh again (`?fresh=1`). */
export type Reader<T> = (fresh: boolean) => Promise<Told<T>>;

/** What is kept for one key. */
export type Entry = {
  /** The last good answer, or null before one came. */
  data: unknown;
  /** When that answer came, in milliseconds, or null. */
  at: number | null;
  /** Why the last read failed, or null when it did not. */
  error: string | null;
  /** The status of the last failed read, or null. */
  status: number | null;
  /** A read is under way. */
  loading: boolean;
  /** The live state showed a change the data does not have yet. */
  stale: boolean;
};

/** An entry before any read. */
export const emptyEntry = (): Entry => ({ data: null, at: null, error: null, status: null, loading: false, stale: false });

/**
 * The answers of the cockpit's reads, by key (the route and its params, like `/api/history/score-pad/409`), with when each came.
 * Kept in memory only: a full page reload starts empty.
 * When the live state shows a run that has ended, the history list and that issue's history are out of date, and
 * the ones on screen are read again.
 */
export const useReadsStore = defineStore('reads', () => {
  const entries = ref<Record<string, Entry>>({});
  /** The keys on screen, with how to read each and how many components show it. */
  const shown = new Map<string, { read: Reader<unknown>; users: number }>();
  /** The number of the last read started for each key: only its answer counts. */
  const last = new Map<string, number>();
  /** How many times each key was marked out of date: a read sent before the last mark cannot clear it. */
  const marks = new Map<string, number>();
  /** When the last read of each key started, in milliseconds. */
  const started = new Map<string, number>();
  /** The late read each key waits for, when `invalidate` was asked sooner than its `every`. */
  const later = new Map<string, ReturnType<typeof setTimeout>>();

  const entry = (key: string): Entry => (entries.value[key] ??= emptyEntry());

  /**
   * Reads a key and keeps the answer. A failure keeps the last data and sets `error` and `status`.
   * @param key the key
   * @param read how to read it
   * @param fresh whether the server reads gh again; always so for a key that is out of date
   */
  async function read<T>(key: string, read: Reader<T>, fresh = false) {
    const n = (last.get(key) ?? 0) + 1;
    last.set(key, n);
    started.set(key, Date.now());
    clearTimeout(later.get(key));
    later.delete(key);
    entry(key).loading = true;
    const marked = marks.get(key) ?? 0;
    const told = await read(fresh || entry(key).stale);
    if (last.get(key) !== n) return; // a later read of this key answers instead
    const e = entry(key);
    e.loading = false;
    // An answer to a read sent before the key was last marked out of date is still out of date.
    const stale = e.stale && (marks.get(key) ?? 0) !== marked;
    if (told.ok) Object.assign(e, { data: told.answer, at: Date.now(), error: null, status: null, stale });
    else Object.assign(e, { error: told.error, status: told.status });
  }

  /**
   * Keeps data a write answered, as if a read brought it. A read started before it no longer counts.
   * @param key the key
   * @param data the data
   */
  function put(key: string, data: unknown) {
    last.set(key, (last.get(key) ?? 0) + 1);
    Object.assign(entry(key), { data, at: Date.now(), error: null, status: null, loading: false });
  }

  /**
   * Notes that a component shows a key, so a change in the live state reads it again.
   * @param key the key
   * @param read how to read it
   */
  function watch<T>(key: string, read: Reader<T>) {
    const on = shown.get(key);
    shown.set(key, { read: read as Reader<unknown>, users: (on?.users ?? 0) + 1 });
  }

  /**
   * Notes that a component no longer shows a key.
   * @param key the key
   */
  function unwatch(key: string) {
    const on = shown.get(key);
    if (!on) return;
    if (on.users > 1) on.users--;
    else shown.delete(key);
  }

  /**
   * Marks keys out of date, and reads again the ones on screen.
   * @param keys the keys
   * @param every the least time in milliseconds between two reads of a key; asked sooner, it reads once when that time
   *   is up (if the key is still on screen). Left out, it reads at once.
   */
  function invalidate(keys: string[], { every = 0 }: { every?: number } = {}) {
    for (const key of keys) {
      entry(key).stale = true;
      marks.set(key, (marks.get(key) ?? 0) + 1);
      if (!shown.has(key) || later.has(key)) continue;
      const wait = (started.get(key) ?? -Infinity) + every - Date.now();
      const again = () => {
        later.delete(key);
        const on = shown.get(key);
        if (on) void read(key, on.read);
      };
      if (wait <= 0) again();
      else later.set(key, setTimeout(again, wait));
    }
  }

  // A run that was running and no longer is has ended: its history has a new run. Runs are told apart by target and
  // issue, each as the path of its history.
  const live = useCockpitStore();
  follow(() => live.running.map((r) => pathOf('GET /api/history/:target/:issue', { target: r.target ?? '', issue: r.issue })), (now, before) => {
    const ended = before.filter((path) => !now.includes(path));
    if (ended.length) invalidate([pathOf('GET /api/history', {}), ...ended]);
  }, { flush: 'sync' }); // every state counts, even two in one tick

  return { entries, read, put, watch, unwatch, invalidate };
});
