import { computed, type ComputedRef, getCurrentScope, type MaybeRefOrGetter, onScopeDispose, toValue, watch } from 'vue';
import { type Reader, useReadsStore } from '../stores/reads';

/** A kept read, as a page shows it. */
export type Cached<T> = {
  /** The last good answer, or null before one came. */
  data: ComputedRef<T | null>;
  /** When it came, in milliseconds, or null. */
  at: ComputedRef<number | null>;
  /** A read is under way. */
  loading: ComputedRef<boolean>;
  /** Why the last read failed, or null. */
  error: ComputedRef<string | null>;
  /** The status of the last failed read, or null. */
  status: ComputedRef<number | null>;
  /** Reads again with `fresh`, so the server reads gh again. */
  reload: () => Promise<void>;
};

/**
 * One read the page keeps between visits (in memory only: a full page reload starts empty). Kept data shows at once,
 * and a read in the background checks it each time a component starts using it, and each time the key changes.
 * Call it in a component's setup.
 * @param key the route and its params, like `/api/history/score-pad/409` (see pathOf); it may change. Null reads nothing and shows no data.
 * @param read how to read it
 * @param options `every`: read again that often, in milliseconds, without fresh, while the key is not null
 * @returns the data, when it came, whether a read is under way, the last error, and reload
 */
export function useCached<T>(key: MaybeRefOrGetter<string | null>, read: Reader<T>, { every }: { every?: number } = {}): Cached<T> {
  const store = useReadsStore();
  const k = computed(() => toValue(key));
  const entry = computed(() => (k.value === null ? undefined : store.entries[k.value]));
  let timer: ReturnType<typeof setInterval> | undefined;

  watch(k, (now, before) => {
    clearInterval(timer);
    if (before != null) store.unwatch(before);
    if (now === null) return;
    store.watch(now, read);
    void store.read(now, read);
    if (every) timer = setInterval(() => void store.read(now, read), every);
  }, { immediate: true });
  if (getCurrentScope()) {
    onScopeDispose(() => {
      clearInterval(timer);
      if (k.value !== null) store.unwatch(k.value);
    });
  }

  return {
    data: computed(() => (entry.value?.data ?? null) as T | null),
    at: computed(() => entry.value?.at ?? null),
    loading: computed(() => entry.value?.loading ?? false),
    error: computed(() => entry.value?.error ?? null),
    status: computed(() => entry.value?.status ?? null),
    reload: async () => {
      if (k.value !== null) await store.read(k.value, read, true);
    },
  };
}
