import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { type Answer, call } from '../../api';
import { DIFF, SHA, scrollDiff } from './fixtures';
import SetupDiff from './SetupDiff.vue';

vi.mock('../../api', () => ({ call: vi.fn() }));
const read = vi.mocked(call as (route: 'GET /api/items/:target/:n/setup-diff', params: object) => Promise<Answer<'GET /api/items/:target/:n/setup-diff'>>);

beforeEach(() => {
  read.mockReset();
  read.mockResolvedValue({ ok: true, answer: { sha: SHA, files: ['package.json', '.npmrc'], diff: DIFF } });
});

async function mountDiff() {
  const diff = mount(SetupDiff, { props: { target: 'score-pad', issue: 407 } });
  await flushPromises();
  return diff;
}

test('the diff of the item shows each file with its counts, the first one open', async () => {
  const diff = await mountDiff();
  expect(read).toHaveBeenCalledWith('GET /api/items/:target/:n/setup-diff', { target: 'score-pad', n: 407 });
  const heads = diff.findAll('.df-h');
  expect(heads.map((h) => h.text())).toEqual(['package.json+2−1', '.npmrc+1−0']);
  expect(heads.map((h) => h.attributes('aria-expanded'))).toEqual(['true', 'false']);
  expect(diff.findAll('.df-b')).toHaveLength(1);
  expect(diff.find('.df-b').attributes('aria-label')).toBe('package.json diff');
  expect(diff.findAll('.df-b .dl').map((l) => l.classes().filter((c) => c !== 'dl'))).toEqual([['hunk'], [], ['del'], ['add'], ['add'], []]);
});

test('a header opens and closes its file', async () => {
  const diff = await mountDiff();
  await diff.findAll('.df-h')[1].trigger('click');
  expect(diff.findAll('.df-b').map((b) => b.attributes('aria-label'))).toEqual(['package.json diff', '.npmrc diff']);
  await diff.findAll('.df-h')[0].trigger('click');
  expect(diff.findAll('.df-b').map((b) => b.attributes('aria-label'))).toEqual(['.npmrc diff']);
});

test('a file counts as read once its diff is scrolled to the end', async () => {
  const diff = await mountDiff();
  expect(diff.emitted('progress')?.at(-1)).toEqual([{ sha: SHA, read: 0, total: 2 }]);
  await scrollDiff(diff.find('.df-b'), 150);
  expect(diff.find('.readmark').exists()).toBe(false);
  await scrollDiff(diff.find('.df-b'), 200);
  expect(diff.findAll('.df-h')[0].find('.readmark').text()).toBe('✔ read');
  expect(diff.find('.prog').attributes()).toMatchObject({ role: 'progressbar', 'aria-valuenow': '1', 'aria-valuemax': '2' });
  expect(diff.emitted('progress')?.at(-1)).toEqual([{ sha: SHA, read: 1, total: 2 }]);
  await diff.findAll('.df-h')[1].trigger('click');
  await scrollDiff(diff.findAll('.df-b')[1], 200);
  expect(diff.emitted('progress')?.at(-1)).toEqual([{ sha: SHA, read: 2, total: 2 }]);
});

test('a diff that cannot be read says why', async () => {
  read.mockResolvedValue({ ok: false, status: 409, error: '#407 is not waiting for setup approval' });
  const diff = await mountDiff();
  expect(diff.find('[role=alert]').text()).toBe('#407 is not waiting for setup approval');
  expect(diff.find('.diff').exists()).toBe(false);
});

test('a file whose diff has no lines counts as read once it is opened', async () => {
  const binary = `diff --git a/x.png b/x.png
index 1111111..2222222 100644
Binary files a/x.png and b/x.png differ
`;
  read.mockResolvedValue({ ok: true, answer: { sha: SHA, files: ['package.json', 'x.png'], diff: DIFF.split('diff --git a/.npmrc')[0] + binary } });
  const diff = await mountDiff();
  await scrollDiff(diff.find('.df-b'), 200);
  expect(diff.emitted('progress')?.at(-1)).toEqual([{ sha: SHA, read: 1, total: 2 }]);
  await diff.findAll('.df-h')[1].trigger('click');
  expect(diff.findAll('.df-h')[1].find('.readmark').text()).toBe('✔ read');
  expect(diff.emitted('progress')?.at(-1)).toEqual([{ sha: SHA, read: 2, total: 2 }]);
});

test('a first file whose diff has no lines counts as read as soon as it shows', async () => {
  read.mockResolvedValue({ ok: true, answer: { sha: SHA, files: ['x.png'], diff: 'diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n' } });
  const diff = await mountDiff();
  expect(diff.emitted('progress')?.at(-1)).toEqual([{ sha: SHA, read: 1, total: 1 }]);
});

test('a file header and its counts explain themselves on hover', async () => {
  const diff = await mountDiff();
  const head = diff.find('.df-h');
  expect(head.attributes('title')).toBe("Show or hide this file's change; scroll it to the end to mark it read");
  expect(head.find('.add-n').attributes('title')).toBe('Lines added');
  expect(head.find('.del-n').attributes('title')).toBe('Lines removed');
});
