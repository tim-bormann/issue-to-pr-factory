import { mount } from '@vue/test-utils';
import { expect, test } from 'vitest';
import CostChart from './CostChart.vue';
import { makeStats } from './fixtures';
import PrChart from './PrChart.vue';
import StatsTiles from './StatsTiles.vue';

const heights = (bar: { findAll(s: string): { attributes(n: string): string | undefined }[] }) =>
  bar.findAll('span').map((s) => s.attributes('style'));

test('a day with no pull requests draws an empty bar, not a gap', () => {
  const chart = mount(PrChart, { props: { stats: makeStats() } });
  const bars = chart.findAll('.bar');
  expect(bars).toHaveLength(3);
  expect(heights(bars[1])).toEqual(['height: 0%;', 'height: 0%;', 'height: 0%;', 'height: 0%;']);
});

test('pull request bars scale to the period\'s busiest day', () => {
  const chart = mount(PrChart, { props: { stats: makeStats() } });
  const bars = chart.findAll('.bar');
  expect(heights(bars[0])).toEqual(['height: 50%;', 'height: 25%;', 'height: 0%;', 'height: 25%;']);
  expect(heights(bars[2])).toEqual(['height: 25%;', 'height: 0%;', 'height: 25%;', 'height: 0%;']);
  expect(bars[0].attributes('title')).toBe('2026-12-01: 2 merged, 1 open, 1 closed unmerged');
});

test('the pull request chart says what it shows', () => {
  const chart = mount(PrChart, { props: { stats: makeStats() } });
  const img = chart.find('[role="img"]');
  expect(img.attributes('aria-label')).toBe('Pull requests per day over 7 days: 3 merged, 1 open, 1 draft, 1 closed unmerged');
  expect(chart.find('.xax').text()).toBe('7 days agotoday');
});

test('cost bars scale to the period\'s dearest day, and a day without cost is an empty bar', () => {
  const chart = mount(CostChart, { props: { stats: makeStats() } });
  const bars = chart.findAll('.bar');
  expect(bars.map((b) => b.find('span').attributes('style'))).toEqual(['height: 100%;', 'height: 0%;', 'height: 56.25%;']);
  expect(bars[0].attributes('title')).toBe('2026-12-01: ≈ $8.00');
  expect(chart.find('[role="img"]').attributes('aria-label')).toBe('Cost per day over 7 days, up to ≈ $8.00 a day');
  expect(chart.find('.tot').text()).toBe('≈ $12.50');
  expect(chart.find('.tot').attributes('title')).toBe('What the runs cost in this period: an estimate at API list price, not your bill');
  expect(chart.find('.xax').text()).toBe('7 days agomax ≈ $8.00today');
});

test('the tiles show the totals', () => {
  const tiles = mount(StatsTiles, { props: { stats: makeStats() } });
  expect(tiles.findAll('.tile').map((t) => [t.find('.lbl').text(), t.find('.v').text()])).toEqual([
    ['pull requests', '5'], ['merged', '3'], ['stops', '4'], ['cost', '≈ $12.50'], ['median time to PR', '41m'],
  ]);
});

test('with no pull request opened, the median time to PR is a dash', () => {
  const stats = makeStats();
  const tiles = mount(StatsTiles, { props: { stats: { ...stats, totals: { ...stats.totals, medianToPrMs: null } } } });
  expect(tiles.findAll('.tile .v')[4].text()).toBe('—');
});

test('each tile says what it counts on hover', () => {
  const tiles = mount(StatsTiles, { props: { stats: makeStats() } });
  expect(tiles.findAll('.tile').map((t) => t.attributes('title'))).toEqual([
    'Pull requests the factory opened in this period', 'Of those, how many are merged',
    'Times a run stopped and waited for you', 'What the runs cost in this period: an estimate at API list price, not your bill',
    'From the start of a run to its pull request: half took longer, half less',
  ]);
});
