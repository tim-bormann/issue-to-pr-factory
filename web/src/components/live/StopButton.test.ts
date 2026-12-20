import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { type Answer, call } from '../../api';
import AppToasts from '../shell/AppToasts.vue';
import StopButton from './StopButton.vue';

vi.mock('../../api', () => ({ call: vi.fn() }));
const stop = vi.mocked(call as (route: 'POST /api/runs/:target/:issue/stop', params: object) => Promise<Answer<'POST /api/runs/:target/:issue/stop'>>);

/** The button with the page's toasts beside it, in the document so focus works. */
function mountStop() {
  const Page = defineComponent(() => () => h('div', [h(StopButton, { target: 'score-pad', issue: 12 }), h(AppToasts)]));
  return mount(Page, { attachTo: document.body });
}

beforeEach(() => {
  vi.useFakeTimers();
  stop.mockReset();
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

test('clicking Stop opens the dialog with focus on Keep running', async () => {
  const page = mountStop();
  expect(page.find('[role=dialog]').exists()).toBe(false);
  await page.find('.btn-stop').trigger('click');
  await page.vm.$nextTick();
  const dialog = page.find('[role=dialog]');
  expect(dialog.text()).toContain('Stop #12?');
  expect(dialog.text()).toContain('The run parks and keeps its work.');
  expect(page.find('.btn-stop').attributes('aria-expanded')).toBe('true');
  expect(document.activeElement?.textContent?.trim()).toBe('Keep running');
  page.unmount();
});

test('Escape closes it without a request', async () => {
  const page = mountStop();
  await page.find('.btn-stop').trigger('click');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await page.vm.$nextTick();
  expect(page.find('[role=dialog]').exists()).toBe(false);
  expect(stop).not.toHaveBeenCalled();
  page.unmount();
});

test('a click outside closes it, a click inside does not', async () => {
  const page = mountStop();
  await page.find('.btn-stop').trigger('click');
  await page.find('[role=dialog] b').trigger('click');
  expect(page.find('[role=dialog]').exists()).toBe(true);
  document.body.click();
  await page.vm.$nextTick();
  expect(page.find('[role=dialog]').exists()).toBe(false);
  page.unmount();
});

test('Keep running closes it without a request', async () => {
  const page = mountStop();
  await page.find('.btn-stop').trigger('click');
  await page.find('[data-keep]').trigger('click');
  expect(page.find('[role=dialog]').exists()).toBe(false);
  expect(stop).not.toHaveBeenCalled();
  page.unmount();
});

test('Stop run calls the stop route once and is disabled until it answers', async () => {
  let answer: (r: { ok: true; answer: { stopped: number } }) => void = () => {};
  stop.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const page = mountStop();
  await page.find('.btn-stop').trigger('click');
  const confirm = page.find('[data-confirm]');
  await confirm.trigger('click');
  await confirm.trigger('click');
  expect(stop).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledWith('POST /api/runs/:target/:issue/stop', { target: 'score-pad', issue: 12 });
  expect(confirm.attributes('disabled')).toBeDefined();
  answer({ ok: true, answer: { stopped: 12 } });
  await flushPromises();
  expect(page.find('[role=dialog]').exists()).toBe(false);
  expect(page.find('.toast').text()).toContain('#12 stopped');
  page.unmount();
});

test('an error shows as a toast', async () => {
  stop.mockResolvedValue({ ok: false, status: 409, error: '#12 has no session running' });
  const page = mountStop();
  await page.find('.btn-stop').trigger('click');
  await page.find('[data-confirm]').trigger('click');
  await flushPromises();
  expect(page.find('.toast').text()).toBe('#12 has no session running');
  expect(page.find('[data-confirm]').exists() && page.find('[data-confirm]').attributes('disabled')).toBeFalsy();
  page.unmount();
});

test('small makes the button small', () => {
  const button = mount(StopButton, { props: { target: 'score-pad', issue: 12, small: true } });
  expect(button.find('.btn-stop').classes()).toContain('btn-sm');
});

test('Stop, Keep running and Stop run say what they do on hover', async () => {
  const page = mountStop();
  expect(page.find('.btn-stop').attributes('title')).toBe('Stop this run: it parks and keeps its work');
  await page.find('.btn-stop').trigger('click');
  expect(page.find('[data-keep]').attributes('title')).toBe('Close this and let the run go on');
  expect(page.find('[data-confirm]').attributes('title')).toBe('Stop the run now');
  page.unmount();
});
