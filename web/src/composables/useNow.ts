import { computed, getCurrentScope, onScopeDispose, type Ref, ref } from 'vue';
import { useCockpitStore } from '../stores/cockpit';

const now = ref(Date.now());
let users = 0;
let timer: ReturnType<typeof setInterval> | undefined;

/**
 * The page's one clock, in milliseconds. It ticks every second while any component uses it, and stays at the
 * time the state froze while the factory is offline. Call it in a component's setup: it stops when that unmounts.
 * @returns the current time, read-only
 */
export function useNow(): Readonly<Ref<number>> {
  const store = useCockpitStore();
  now.value = Date.now(); // a new user must not show the age of the last tick
  if (users++ === 0) timer = setInterval(() => { now.value = Date.now(); }, 1000);
  if (getCurrentScope()) {
    onScopeDispose(() => {
      if (--users === 0) clearInterval(timer);
    });
  }
  return computed(() => store.frozenAt ?? now.value);
}
