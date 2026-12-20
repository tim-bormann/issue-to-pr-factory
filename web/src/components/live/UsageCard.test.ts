import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { afterEach, expect, test, vi } from 'vitest';
import { makeRun } from './fixtures';
import UsageCard from './UsageCard.vue';

afterEach(() => vi.unstubAllGlobals());

const value = (card: ReturnType<typeof mount>, term: string) =>
  card.findAll('.u-grid > div').find((d) => d.find('dt').text() === term)?.find('dd').text();

test('shows cost, tokens, cached share, out and sessions', () => {
  const card = mount(UsageCard, { props: { run: makeRun({ costUsd: 3.5, tokensIn: 200_000, cachedIn: 150_000, tokensOut: 1500, sessions: 2 }) } });
  expect(card.find('.u-cost').text()).toBe('≈ $3.50');
  expect(value(card, 'tokens in')).toBe('200k');
  expect(value(card, 'cached')).toBe('75%');
  expect(value(card, 'out')).toBe('1.5k');
  expect(value(card, 'sessions')).toBe('2');
});

test('no tokens yet reads 0% cached', () => {
  const card = mount(UsageCard, { props: { run: makeRun() } });
  expect(value(card, 'cached')).toBe('0%');
  expect(card.text()).not.toContain('NaN');
});

test('denials show in a warn box, none in a quiet one', () => {
  expect(mount(UsageCard, { props: { run: makeRun({ denials: 2 }) } }).find('.denied.warn').text()).toContain('2 denied');
  expect(mount(UsageCard, { props: { run: makeRun() } }).find('.denied.ok').text()).toBe('0 denied');
});

test('a number that changed flashes, the others do not', async () => {
  const card = mount(UsageCard, { props: { run: makeRun({ costUsd: 1 }) } });
  expect(card.find('.u-cost').classes()).not.toContain('flash');
  await card.setProps({ run: makeRun({ costUsd: 2 }) });
  expect(card.find('.u-cost').classes()).toContain('flash');
  expect(card.find('[data-u=tin]').classes()).not.toContain('flash');
});

test('another run shown does not flash its numbers', async () => {
  const card = mount(UsageCard, { props: { run: makeRun({ issue: 1, costUsd: 1, tokensIn: 10 }) } });
  await card.setProps({ run: makeRun({ issue: 2, costUsd: 2, tokensIn: 20 }) });
  expect(card.findAll('.flash')).toHaveLength(0);
});

test('after switching runs, a change of the same run flashes again', async () => {
  const card = mount(UsageCard, { props: { run: makeRun({ issue: 1, costUsd: 1 }) } });
  await card.setProps({ run: makeRun({ issue: 2, costUsd: 2 }) });
  await card.setProps({ run: makeRun({ issue: 2, costUsd: 3 }) });
  expect(card.find('.u-cost').classes()).toContain('flash');
});

test('the cost and the cached share explain themselves on hover', () => {
  const card = mount(UsageCard, { props: { run: makeRun() } });
  expect(card.find('[data-u=cost]').attributes('title')).toBe('What the run has cost so far: an estimate at API list price, not your bill');
  expect(card.findAll('.u-grid > div').map((d) => d.attributes('title'))).toEqual([
    'Input tokens', 'Share of input tokens read from the cache', 'Output tokens', 'Agent sessions started',
  ]);
});

const refusals = Array.from({ length: 3 }, () => ({ stage: 'review', session: 'review', tool: 'Read', input: '/tmp/x/web.diff', reason: 'Not allowed.' }));

test('a click on "3 denied" opens the list of the run\'s refused calls, and the next one closes it', async () => {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(new Response(JSON.stringify({ refusals })));
  });
  const card = mount(UsageCard, { props: { run: makeRun({ denials: 3 }) }, global: { plugins: [createPinia()] } });
  const button = card.find('.denied button');
  expect(button.attributes('aria-expanded')).toBe('false');
  expect(urls).toEqual([]);
  await button.trigger('click');
  await flushPromises();
  expect(urls).toEqual(['/api/runs/score-pad/7/refusals']);
  expect(button.attributes('aria-expanded')).toBe('true');
  expect(card.findAll('[data-refusals] li')).toHaveLength(1);
  const row = card.find('[data-refusals] li').text();
  for (const part of ['Read', '×3', '/tmp/x/web.diff', 'review session', 'Not allowed.']) expect(row).toContain(part);
  await button.trigger('click');
  expect(card.find('[data-refusals]').exists()).toBe(false);
});

test('an open list is read again when the run counts another refusal', async () => {
  let n = 1;
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ refusals: refusals.slice(0, n) }))));
  const card = mount(UsageCard, { props: { run: makeRun({ denials: 1 }) }, global: { plugins: [createPinia()] } });
  await card.find('.denied button').trigger('click');
  await flushPromises();
  expect(card.find('[data-refusals]').text()).not.toContain('×');
  n = 3;
  await card.setProps({ run: makeRun({ denials: 3 }) });
  await flushPromises();
  expect(card.find('[data-refusals]').text()).toContain('×3');
});

test('a list that could not be read says why', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ error: '#7 has no run logs' }), { status: 404 })));
  const card = mount(UsageCard, { props: { run: makeRun({ denials: 1 }) }, global: { plugins: [createPinia()] } });
  await card.find('.denied button').trigger('click');
  await flushPromises();
  expect(card.find('[role=alert]').text()).toBe('Could not load the list: #7 has no run logs');
});
