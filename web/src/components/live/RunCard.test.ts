import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Run } from '../../types';
import ActivityFeed from './ActivityFeed.vue';
import { makeRun, NOW } from './fixtures';
import { useCockpitStore } from '../../stores/cockpit';
import { useSettingsStore } from '../../stores/settings';
import IdleReadout from './IdleReadout.vue';
import RunCard from './RunCard.vue';
import RunPipeline from './RunPipeline.vue';
import StopButton from './StopButton.vue';

function mountCard(run: Run) {
  return mount(RunCard, { props: { run } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  setActivePinia(createPinia());
});

afterEach(() => vi.useRealTimers());

const running = makeRun({
  issue: 13, stage: 'review', title: 'Add a sort order', startedAt: NOW - 125_000, lastStepAt: NOW - 7000,
  step: 'npm test', steps: [{ name: 'checks', kind: 'factory', at: NOW - 7000, failed: false }],
});

test('the header has the tag, the stage, a small Stop and the title', () => {
  const card = mountCard(running);
  expect(card.find('.tag').text()).toBe('#13');
  expect(card.find('.chip').text()).toBe('review');
  expect(card.findComponent(StopButton).props()).toMatchObject({ issue: 13, small: true });
  expect(card.find('h3').text()).toBe('Add a sort order');
});

test('shows Elapsed and Since last step', () => {
  const card = mountCard(running);
  expect(card.find('[data-elapsed]').text()).toBe('2:05');
  expect(card.find('[data-idle]').text()).toBe('0:07');
});

test('Since last step shows the idle limit and its gauge across the card', () => {
  useSettingsStore().settings = {
    settings: [{ key: 'sessionIdleMin', value: 25, source: 'default', editable: true, applies: 'now', fileValue: 25 }],
    restartNeeded: [],
  };
  const card = mountCard(running);
  expect(card.findComponent(IdleReadout).props()).toMatchObject({ run: running, fill: true });
  expect(card.find('[data-idle-limit]').text()).toBe('of 25:00 idle limit');
  expect(card.find('.gauge').attributes('role')).toBe('meter');
});

test('the pipeline is compact', () => {
  expect(mountCard(running).findComponent(RunPipeline).props('compact')).toBe(true);
});

test('the Now box shows the step, its kind, its time and the command', () => {
  const now = mountCard(running).find('.now');
  expect(now.find('b').text()).toBe('checks');
  expect(now.find('.chip').text()).toBe('factory');
  expect(now.find('[data-step-time]').text()).toBe('0:07');
  expect(now.find('.cmd').text()).toBe('npm test');
  expect(now.find('.cmd').classes()).toContain('ell');
});

test('no step yet, no Now box', () => {
  expect(mountCard(makeRun()).find('.now').exists()).toBe(false);
});

test('one usage line', () => {
  const card = mountCard(makeRun({ costUsd: 3.5, tokensIn: 2000, cachedIn: 1000, tokensOut: 812, sessions: 2, denials: 1 }));
  expect(card.find('.uline').text()).toBe('cost≈ $3.50in2.0kcached50%out812sessions2denied1');
});

test('the activity shows the last 5 lines', () => {
  expect(mountCard(running).findComponent(ActivityFeed).props('limit')).toBe(5);
});

test('a halted factory parks the Now box: a pause icon, the parked class, the wait-coloured time', () => {
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'stopped', warnings: [], poll: null, nextCheckAt: null, runs: [running] });
  const now = mountCard(running).find('.now');
  expect(now.classes()).toContain('parked');
  expect(now.find('.now-h .ico').exists()).toBe(true);
  expect(now.find('.live').exists()).toBe(false);
  expect(now.find('[data-step-time]').classes()).toContain('parked');
});

test('a running factory keeps the live dot in the Now box', () => {
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [running] });
  const now = mountCard(running).find('.now');
  expect(now.classes()).not.toContain('parked');
  expect(now.find('.live').exists()).toBe(true);
  expect(now.find('.now-h .ico').exists()).toBe(false);
});

test('the stage chip, the step kind and the usage line explain themselves on hover', () => {
  const card = mountCard(running);
  expect(card.find('.rc-top .chip').attributes('title')).toBe('The stage this run is in');
  expect(card.find('.now .chip').attributes('title')).toBe('A step the factory runs itself, no agent');
  expect(card.findAll('.uline span').map((s) => s.attributes('title'))).toEqual([
    'What the run has cost so far: an estimate at API list price, not your bill', 'Input tokens', 'Share of input tokens read from the cache', 'Output tokens',
    'Agent sessions started', 'Tool calls the agent was denied',
  ]);
});

test('a click on the denied count opens the list of refused calls under the usage line', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({
    refusals: [{ stage: 'implement', session: 'implement', tool: 'Write', input: '/tmp/x/edit.py', reason: null }],
  }))));
  const card = mountCard(makeRun({ denials: 1 }));
  await card.find('.uline button').trigger('click');
  await flushPromises();
  expect(card.find('[data-refusals]').text()).toContain('/tmp/x/edit.py');
  expect(card.find('[data-refusals]').text()).toContain('the log gives no reason');
  vi.unstubAllGlobals();
  expect(mountCard(makeRun()).find('.uline button').exists()).toBe(false);
});
