import { mount } from '@vue/test-utils';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { useCockpitStore } from '../stores/cockpit';
import { useNow } from './useNow';

const Clock = defineComponent({
  setup() {
    const now = useNow();
    return () => h('span', String(now.value));
  },
});

let pinia: Pinia;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  vi.useRealTimers();
});

test('the clock ticks every second', async () => {
  const clock = mount(Clock, { global: { plugins: [pinia] } });
  expect(clock.text()).toBe('10000');
  await vi.advanceTimersByTimeAsync(1000);
  expect(clock.text()).toBe('11000');
  clock.unmount();
});

test('every user shares one timer, which stops when the last one leaves', () => {
  const a = mount(Clock, { global: { plugins: [pinia] } });
  const b = mount(Clock, { global: { plugins: [pinia] } });
  expect(vi.getTimerCount()).toBe(1);
  a.unmount();
  expect(vi.getTimerCount()).toBe(1);
  b.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('a new user reads the time at once, not the last tick', () => {
  const a = mount(Clock, { global: { plugins: [pinia] } });
  vi.setSystemTime(190_000);
  const b = mount(Clock, { global: { plugins: [pinia] } });
  expect(b.text()).toBe('190000');
  a.unmount();
  b.unmount();
});

test('offline, the clock stays at the time the state froze', async () => {
  const clock = mount(Clock, { global: { plugins: [pinia] } });
  useCockpitStore().lost();
  await vi.advanceTimersByTimeAsync(5000);
  expect(clock.text()).toBe('10000');
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [] });
  await vi.advanceTimersByTimeAsync(1000);
  expect(clock.text()).toBe('16000');
  clock.unmount();
});
