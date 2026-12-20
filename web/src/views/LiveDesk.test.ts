import { mount } from '@vue/test-utils';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import { makeRun, NOW } from '../components/live/fixtures';
import { createAppRouter } from '../router';
import { useCockpitStore } from '../stores/cockpit';
import { useSettingsStore } from '../stores/settings';
import type { Run } from '../types';
import StopButton from '../components/live/StopButton.vue';
import LiveDesk from './LiveDesk.vue';

let pinia: Pinia;

async function mountDesk(runs: Run[], path = '/live') {
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const desk = mount(LiveDesk, { global: { plugins: [pinia, router] } });
  return { desk, router };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  pinia = createPinia();
  setActivePinia(pinia);
  // The desk reads the settings for the idle limit; no factory answers here.
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('no running runs says Nothing to do. with the label hint', async () => {
  const { desk } = await mountDesk([makeRun({ status: 'done', endedAt: NOW, end: 'merged' })]);
  expect(desk.find('.empty').text()).toContain('Nothing to do.');
  expect(desk.find('.empty').text()).toContain('agent:implement');
  expect(desk.find('[aria-label="Run pipeline"]').exists()).toBe(false);
});

test('shows the oldest running run when none is selected', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 5, startedAt: NOW - 1000 }), makeRun({ issue: 4, startedAt: NOW - 9000 })]);
  expect(desk.find('.head .tag').text()).toBe('#4');
});

test('?run=13 shows run 13', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 12 }), makeRun({ issue: 13, title: 'Thirteen' })], '/live?run=13');
  expect(desk.find('.head .tag').text()).toBe('#13');
  expect(desk.find('h1').text()).toBe('Thirteen');
});

test('selecting another run in the route shows it', async () => {
  const { desk, router } = await mountDesk([makeRun({ issue: 12 }), makeRun({ issue: 13 })], '/live?run=13');
  await router.push('/live?run=12');
  expect(desk.find('.head .tag').text()).toBe('#12');
});

test('a 120-character title and step have the ellipsis classes', async () => {
  const long = 'x'.repeat(120);
  const { desk } = await mountDesk([
    makeRun({ title: long, step: long, steps: [{ name: 'checks', kind: 'factory', at: NOW - 5000, failed: false }] }),
  ]);
  expect(desk.find('h1').text()).toBe(long);
  expect(desk.find('h1').classes()).toContain('ell');
  expect(desk.find('.ro-cmd').classes()).toContain('ell');
});

test('the header shows the stage, the branch and the link to the issue', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 13, stage: 'review' })]);
  expect(desk.find('.meta .chip').text()).toBe('review');
  expect(desk.find('.meta').text()).toContain('factory/issue-13');
  expect(desk.find('.meta a').attributes('href')).toBe('https://github.com/acme/score-pad/issues/13');
});

test('the pipeline card shows Elapsed and Since last step', async () => {
  const { desk } = await mountDesk([makeRun({ startedAt: NOW - 125_000, lastStepAt: NOW - 7000 })]);
  expect(desk.find('[data-elapsed]').text()).toBe('2:05');
  expect(desk.find('[data-idle]').text()).toBe('0:07');
});

test('activity and usage sit side by side', async () => {
  const { desk } = await mountDesk([makeRun({ activity: [{ session: 'implement', text: '📖 a.mjs', at: NOW - 1000 }] })]);
  expect(desk.find('.bottom [aria-label=Activity] .fr-arg').text()).toBe('a.mjs');
  expect(desk.find('.bottom .usage').exists()).toBe(true);
});

const IDLE_25 = {
  settings: [{ key: 'sessionIdleMin', value: 25, source: 'default' as const, editable: true, applies: 'now' as const, fileValue: 25 }],
  restartNeeded: [],
};

test('Since last step shows the idle limit and a gauge of how much of it has passed', async () => {
  useSettingsStore().settings = IDLE_25;
  const { desk } = await mountDesk([makeRun({ lastStepAt: NOW - 15 * 60_000 })]);
  expect(desk.find('[data-idle-limit]').text()).toBe('of 25:00 idle limit');
  const gauge = desk.find('.gauge');
  expect(gauge.attributes('role')).toBe('meter');
  expect(gauge.attributes('aria-valuenow')).toBe('60');
  expect(gauge.find('span').attributes('style')).toContain('width: 60%');
  expect(gauge.classes()).not.toContain('warn');
});

test('the gauge warns past 80% of the idle limit and stops at 100%', async () => {
  useSettingsStore().settings = IDLE_25;
  const { desk } = await mountDesk([makeRun({ lastStepAt: NOW - 21 * 60_000 })]);
  expect(desk.find('.gauge').classes()).toContain('warn');
  const late = await mountDesk([makeRun({ lastStepAt: NOW - 40 * 60_000 })]);
  expect(late.desk.find('.gauge').attributes('aria-valuenow')).toBe('100');
});

test('the desk reads the idle limit from the settings when they are not read yet', async () => {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(new Response(JSON.stringify(IDLE_25), { status: 200 }));
  });
  const { desk } = await mountDesk([makeRun({ lastStepAt: NOW - 60_000 })]);
  await flushPromises();
  expect(urls).toEqual(['/api/settings']);
  expect(desk.find('[data-idle-limit]').text()).toBe('of 25:00 idle limit');
});

test('without the settings Since last step shows the time only', async () => {
  const { desk } = await mountDesk([makeRun({ lastStepAt: NOW - 60_000 })]);
  await flushPromises();
  expect(desk.find('[data-idle]').text()).toBe('1:00');
  expect(desk.find('[data-idle-limit]').exists()).toBe(false);
  expect(desk.find('.gauge').exists()).toBe(false);
});

test('/run/13 shows run 13', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 12 }), makeRun({ issue: 13, title: 'Thirteen' })], '/run/13');
  expect(desk.find('.head .tag').text()).toBe('#13');
});

test('/run/99 for an issue that is not running says so and links to its history', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 12 })], '/run/99');
  expect(desk.find('.empty').text()).toContain('#99 is not running.');
  expect(desk.find('.empty a').text()).toBe('See its history');
  expect(desk.find('.empty a').attributes('href')).toBe('/history/99');
  expect(desk.text()).not.toContain('Nothing to do.');
  expect(desk.find('.head .tag').exists()).toBe(false);
});

test('/run/13 for a run that has ended shows its details, with no Stop button', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 13, title: 'Thirteen', status: 'done', endedAt: NOW, end: 'merged' })], '/run/13');
  expect(desk.find('.head .tag').text()).toBe('#13');
  expect(desk.find('h1').text()).toBe('Thirteen');
  expect(desk.text()).not.toContain('is not running');
  expect(desk.findComponent(StopButton).exists()).toBe(false);
});

test('/run/13 for an ended run shows it, not another run that runs', async () => {
  const { desk } = await mountDesk([
    makeRun({ issue: 12 }), makeRun({ issue: 13, title: 'Thirteen', status: 'failed', endedAt: NOW, end: 'failed' }),
  ], '/run/13');
  expect(desk.find('.head .tag').text()).toBe('#13');
});

test('an ended run on /run/13 stops its clocks at its end', async () => {
  const { desk } = await mountDesk([
    makeRun({ issue: 13, status: 'done', startedAt: NOW - 600_000, lastStepAt: NOW - 300_000, endedAt: NOW - 240_000, end: 'merged' }),
  ], '/run/13');
  expect(desk.find('[data-elapsed]').text()).toBe('6:00');
  expect(desk.find('[data-idle]').text()).toBe('1:00');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(desk.find('[data-elapsed]').text()).toBe('6:00');
  expect(desk.find('[data-idle]').text()).toBe('1:00');
});

test('an ended run on /run/13 sums up its last round instead of saying now', async () => {
  const { desk } = await mountDesk([
    makeRun({
      issue: 13, status: 'done', startedAt: NOW - 600_000, endedAt: NOW - 240_000, end: 'merged',
      steps: [
        { name: 'implement', kind: 'agent', at: NOW - 600_000, failed: false },
        { name: 'checks', kind: 'factory', at: NOW - 300_000, failed: false },
      ],
    }),
  ], '/run/13');
  const label = desk.find('[aria-label="Run pipeline"] .rnd-l');
  expect(label.find('.lbl').text()).toBe('Round 1');
  expect(label.find('.mono').text()).toBe('6m · 2 steps');
});

test('/live does not show an ended run, even when it is the only one', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 13, status: 'done', endedAt: NOW, end: 'merged' })], '/live?run=13');
  expect(desk.find('.empty').text()).toContain('Nothing to do.');
});

test('while connecting, the desk says so in the loading card, not Nothing to do.', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/live');
  const desk = mount(LiveDesk, { global: { plugins: [pinia, router] } });
  expect(desk.find('[role=status] b').text()).toBe('Connecting to the factory…');
  expect(desk.find('[aria-busy="true"]').find('[role=status]').exists()).toBe(true);
  expect(desk.text()).not.toContain('Nothing to do.');
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [] });
  await desk.vm.$nextTick();
  expect(desk.find('[role=status]').exists()).toBe(false);
  expect(desk.text()).toContain('Nothing to do.');
});

test('/run/99 while connecting shows the loading card, not that #99 is not running', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/run/99');
  const desk = mount(LiveDesk, { global: { plugins: [pinia, router] } });
  expect(desk.find('[role=status] b').text()).toBe('Connecting to the factory…');
  expect(desk.text()).not.toContain('is not running');
});

test('the header has the Stop button for the shown run', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 13 })]);
  expect(desk.findComponent(StopButton).props('issue')).toBe(13);
  expect(desk.find('.top .btn-stop').exists()).toBe(true);
});

test('the stage, the branch, the issue link and the session explain themselves on hover', async () => {
  const { desk } = await mountDesk([makeRun({ issue: 13, session: 'implement' })]);
  expect(desk.find('.meta .chip').attributes('title')).toBe('The stage this run is in');
  expect(desk.find('.meta .branch').attributes('title')).toBe('The branch the run works on');
  expect(desk.find('.meta a').attributes('title')).toBe('Open the issue on GitHub in a new tab');
  expect(desk.find('.card-h .chip').attributes('title')).toBe('The agent session that runs now');
});

test('an open Stop popup does not move to the next run when the shown run ends', async () => {
  const next = makeRun({ issue: 13, startedAt: NOW - 1000 });
  const { desk } = await mountDesk([makeRun({ issue: 12, startedAt: NOW - 9000 }), next]);
  await desk.find('.top .btn-stop').trigger('click');
  expect(desk.find('[role=dialog]').text()).toContain('Stop #12?');
  useCockpitStore().receive({ repo: 'acme/score-pad', phase: 'running', warnings: [], poll: null, nextCheckAt: null, runs: [next] });
  await desk.vm.$nextTick();
  expect(desk.find('.head .tag').text()).toBe('#13');
  expect(desk.find('[role=dialog]').exists()).toBe(false);
});

test("the issue link goes to the run's own repo, or the factory's when the run names none", async () => {
  const link = async (run: Run) => (await mountDesk([run])).desk.find('.meta a').attributes('href');
  expect(await link(makeRun({ issue: 12, target: 'api', repo: 'acme/api' }))).toBe('https://github.com/acme/api/issues/12');
  expect(await link(makeRun({ issue: 12 }))).toBe('https://github.com/acme/score-pad/issues/12');
});
