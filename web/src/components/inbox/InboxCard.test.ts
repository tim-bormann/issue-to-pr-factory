import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, type Router } from 'vue-router';
import { call } from '../../api';
import { useToasts } from '../../composables/useToasts';
import type { Item } from '../../model/inbox';
import { createAppRouter } from '../../router';
import { useInboxStore } from '../../stores/inbox';
import AnswerForm from './AnswerForm.vue';
import ConfidenceBar from './ConfidenceBar.vue';
import { DIFF, fakeCall, makeInbox, makeReady, makeSetup, makeStopped, ok, type Routes, SHA, scrollDiff } from './fixtures';
import InboxCard from './InboxCard.vue';

vi.mock('../../api', async (actual) => ({ ...(await actual<typeof import('../../api')>()), call: vi.fn() }));

const RETRY = 'POST /api/items/:target/:n/retry';
let routes: Routes;
let callsOf: (route: string) => unknown[][];

const NOW = Date.parse('2026-12-03T13:00:00Z');
let router: Router;

beforeEach(async () => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  routes = {
    'GET /api/inbox': ok(makeInbox()),
    [RETRY]: ok({ retried: 1 }),
    'POST /api/issues/:target/:n/approve': ok({ approved: 5, stage: 'implement' }),
    'GET /api/items/:target/:n/setup-diff': ok({ sha: SHA, files: ['package.json', '.npmrc'], diff: DIFF }),
    'POST /api/items/:target/:n/approve-setup': ok({ approvedSetup: 7, sha: SHA }),
    'POST /api/issues/:target/:n/backlog': ok({ number: 5, backlog: true }),
  };
  callsOf = fakeCall(call, routes);
  router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

async function mountCard(entry: Item, compact = false) {
  const card = mount(InboxCard, { props: { entry, compact }, global: { plugins: [router] } });
  await flushPromises();
  return card;
}

// The card's head, one space between its parts.
const head = (card: { find(s: string): { text(): string } }) => card.find('.ic-h').text().replace(/\s+/g, ' ');
const lastToast = () => useToasts().toasts.value.at(-1)?.text;
const stopped = (over = {}): Item => ({ kind: 'stopped', item: makeStopped({ number: 1, title: 'Keep scores after reload', reworks: 2, ...over }) });

test('a stopped card shows the detail and the whole reason the answer gives, not its own reading of the stop', async () => {
  const card = await mountCard(stopped({ stop: '🏭 **Factory stopped (implement).**\n\nOne.\n\nTwo.', detail: 'Given detail', more: 'Given more' }));
  expect(card.find('.detail').text()).toBe('Given detail');
  expect(card.find('details.more .log').text()).toBe('Given more');
});

test('the badge and the age are one group in the card\'s head, so they wrap together', async () => {
  for (const compact of [false, true]) {
    for (const entry of [stopped(), { kind: 'setup', item: makeSetup({ number: 7 }) } as Item]) {
      const meta = (await mountCard(entry, compact)).find('.ic-h > .ic-meta');
      expect(meta.find('.pill').exists()).toBe(true);
      expect(meta.find('.when').exists()).toBe(true);
    }
  }
});

test('a stopped card shows the issue, its stage, the reason, when, the detail and the whole stop under Details', async () => {
  const card = await mountCard(stopped());
  expect(card.attributes('aria-label')).toBe('#1 stopped');
  expect(head(card)).toBe('#1Keep scores after reloadimplement ⏸ stopped 3h ago');
  expect(card.find('.ic-reason').text()).toBe('a check failed ×2');
  expect(card.find('.detail').text()).toBe('expected 1, got 2');
  expect(card.find('details.more .log').exists()).toBe(false);
  expect(card.find('a[target=_blank]').attributes('href')).toBe('https://github.com/acme/score-pad/issues/1');
  expect(card.find('.ic-a .btn-primary').text()).toBe('Retry');
  expect(card.findComponent(ConfidenceBar).exists()).toBe(false);
});

test('a stop that says more shows it under Details', async () => {
  const card = await mountCard(stopped({ detail: '`npm test` failed:', more: '`npm test` failed:\n\nexpected 1, got 2' }));
  expect(card.find('.detail').text()).toBe('npm test failed:');
  expect(card.find('.detail code').text()).toBe('npm test');
  expect(card.findAll('details.more .log p').map((p) => p.text())).toEqual(['npm test failed:', 'expected 1, got 2']);
});

test('a stop shows its markdown formatted, with code blocks kept as they are', async () => {
  const more = '**A check failed.**\n\n- `npm test`\n\n```\nexpected 1\ngot 2\n```';
  const card = await mountCard(stopped({ detail: '**A check failed.**', more }));
  expect(card.find('.detail strong').text()).toBe('A check failed.');
  expect(card.find('details.more .log li code').text()).toBe('npm test');
  expect(card.find('details.more .log pre').text()).toBe('expected 1\ngot 2');
});

test('a failed check shows its folded output without the raw details tags', async () => {
  // The shape folded() in lib/run.mjs writes into checkFailed stops.
  const detail = '`npm test` failed when the factory ran the checks:';
  const all = `${detail}\n\n<details><summary>Output (2 lines)</summary>\n\n\`\`\`\n✖ scores survive\nexpected 1\n\`\`\`\n\n</details>`;
  const card = await mountCard(stopped({ detail, more: all }));
  const more = card.find('details.more .log');
  expect(more.text()).not.toContain('<details>');
  expect(more.text()).not.toContain('</details>');
  expect(more.text()).not.toContain('<summary>');
  expect(more.text()).toContain('Output (2 lines)');
  expect(more.find('pre').text()).toBe('✖ scores survive\nexpected 1');
});

test('the line under the title stays one line, without breaks or list and fence markers', async () => {
  const lines = await mountCard(stopped({ detail: '✖ scores survive\nexpected 1\n✖ clearing', more: '✖ scores survive\nexpected 1\n✖ clearing\n\nmore' }));
  expect(lines.find('.detail br').exists()).toBe(false);
  expect(lines.find('.detail').text()).toBe('✖ scores survive expected 1 ✖ clearing');
  const list = await mountCard(stopped({ detail: 'The branch changes CI workflow files:\n- `.github/workflows/ci.yml`', more: 'The branch changes CI workflow files:\n- `.github/workflows/ci.yml`\n\nmore' }));
  expect(list.find('.detail').text()).toBe('The branch changes CI workflow files: .github/workflows/ci.yml');
  expect(list.find('.detail code').text()).toBe('.github/workflows/ci.yml');
  const fenced = await mountCard(stopped({ detail: '```\nfoo\n```', more: '```\nfoo\n```\n\nmore' }));
  expect(fenced.find('.detail').text()).toBe('foo');
});

test('a stop that was not clear shows the confidence and puts Answer and retry first', async () => {
  const card = await mountCard(stopped({ label: 'not clear enough', confidence: 55, needs: 70 }));
  expect(card.findComponent(ConfidenceBar).props()).toEqual({ confidence: 55, needs: 70 });
  expect(card.find('.ic-a .btn-primary').text()).toBe('Answer and retry');
});

// A not-clear stop whose confidence passed, blocked by two contradictions, a wrong claim and a checkable score of 1.
const NOT_CLEAR_REASON = 'This issue is not clear enough to build without guessing (confidence 85 of 100, needs 70; clarity 2 · size 3 · checkable 1).'
  + '\n\nContradictions:\n\n- Title says rows, body says columns\n- B\n\nClaims the code does not support:\n\n- C: d\n\nQuestions:\n\n- Which page?\n\nAnswer in a comment, then remove the label.';
const blocked = (over = {}): Item => stopped({
  label: 'not clear enough', stage: 'gate', confidence: 85, needs: 70, stop: `🏭 **Factory stopped (gate).**\n\n${NOT_CLEAR_REASON}`,
  detail: NOT_CLEAR_REASON.split('\n\n')[0], more: NOT_CLEAR_REASON,
  blockers: { contradictions: ['Title says rows, body says columns', 'B'], wrongClaims: ['C: d'], low: ['checkable'], questions: ['Which page?'] }, ...over,
});

test('a not-clear stop names what blocked it, the reworks chip stays', async () => {
  const card = await mountCard(blocked());
  expect(card.find('.ic-reason').text().replace(/\s+/g, ' ')).toBe('Blocked by: 2 contradictions · 1 wrong claim · checkable 1/3 ×2');
});

test('a not-clear stop whose confidence passed says so instead of the bar', async () => {
  const card = await mountCard(blocked());
  expect(card.findComponent(ConfidenceBar).exists()).toBe(false);
  expect(card.find('.passed').text()).toBe('✓ confidence 85 (needs 70)');
});

test('a not-clear stop with low confidence keeps the bar and names it first', async () => {
  const card = await mountCard(blocked({ confidence: 55, blockers: { contradictions: [], wrongClaims: ['C: d', 'E: f'], low: ['clarity', 'size'], questions: [] } }));
  expect(card.find('.ic-reason').text().replace(/\s+/g, ' ')).toBe('Blocked by: confidence 55 · 2 wrong claims · clarity 1/3 · size 1/3 ×2');
  expect(card.findComponent(ConfidenceBar).props()).toEqual({ confidence: 55, needs: 70 });
  expect(card.find('.passed').exists()).toBe(false);
});

test('a not-clear stop blocked by confidence alone says so', async () => {
  const card = await mountCard(blocked({ confidence: 55, blockers: { contradictions: [], wrongClaims: [], low: [], questions: ['Which page?'] } }));
  expect(card.find('.ic-reason').text().replace(/\s+/g, ' ')).toBe('Blocked by: confidence 55 ×2');
  expect(card.findComponent(ConfidenceBar).exists()).toBe(true);
  expect(card.find('.detail').exists()).toBe(false);
});

test('a blocked card shows the first contradiction as its detail', async () => {
  const card = await mountCard(blocked());
  expect(card.find('.detail').text()).toBe('Title says rows, body says columns');
});

test('a blocked card without contradictions shows the first wrong claim', async () => {
  const card = await mountCard(blocked({ blockers: { contradictions: [], wrongClaims: ['C: d', 'E: f'], low: [], questions: ['Which page?'] } }));
  expect(card.find('.detail').text()).toBe('C: d');
});

const questionsOf = (card: Awaited<ReturnType<typeof mountCard>>) => card.findAll('ol.questions > li').map((li) => li.text());

test('a blocked card lists its questions, numbered, as markdown', async () => {
  expect(questionsOf(await mountCard(blocked()))).toEqual(['Which page?']);
  const many = await mountCard(blocked({ blockers: { contradictions: ['A'], wrongClaims: [], low: [],
    questions: ['Should this run build that plan?', 'Which `page`?', 'Why?'] } }));
  expect(questionsOf(many)).toEqual(['Should this run build that plan?', 'Which page?', 'Why?']);
  expect(many.find('ol.questions code').text()).toBe('page');
  const none = await mountCard(blocked({ blockers: { contradictions: ['A'], wrongClaims: [], low: [], questions: [] } }));
  expect(none.find('.questions').exists()).toBe(false);
});

test('a blocked card holds the whole stop text after its heading under Details', async () => {
  const card = await mountCard(blocked());
  const log = card.find('details.more .log');
  expect(log.findAll('p').map((p) => p.text())).toEqual([
    'This issue is not clear enough to build without guessing (confidence 85 of 100, needs 70; clarity 2 · size 3 · checkable 1).',
    'Contradictions:', 'Claims the code does not support:', 'Questions:', 'Answer in a comment, then remove the label.',
  ]);
  expect(log.findAll('li').map((li) => li.text())).toEqual(['Title says rows, body says columns', 'B', 'C: d', 'Which page?']);
});

test('a compact blocked card shows the same, without Details', async () => {
  const card = await mountCard(blocked(), true);
  expect(card.find('.ic-reason').text().replace(/\s+/g, ' ')).toBe('Blocked by: 2 contradictions · 1 wrong claim · checkable 1/3 ×2');
  expect(card.find('.passed').text()).toBe('✓ confidence 85 (needs 70)');
  expect(card.find('.detail').text()).toBe('Title says rows, body says columns');
  expect(questionsOf(card)).toEqual(['Which page?']);
  expect(card.find('details.more').exists()).toBe(false);
});

test('a not-clear stop with nothing to name, or without blockers, looks as before', async () => {
  for (const blockers of [null, { contradictions: [], wrongClaims: [], low: [], questions: ['Which page?'] }]) {
    const detail = 'This issue is not clear enough (confidence 85 of 100, needs 70).';
    const card = await mountCard(blocked({ detail, more: `${detail}\n\nQuestions:\n\n- Which page?`, blockers }));
    expect(card.find('.ic-reason').text().replace(/\s+/g, ' ')).toBe('not clear enough ×2');
    expect(card.findComponent(ConfidenceBar).props()).toEqual({ confidence: 85, needs: 70 });
    expect(card.find('.passed').exists()).toBe(false);
    expect(card.find('.detail').text()).toBe('This issue is not clear enough (confidence 85 of 100, needs 70).');
    expect(card.find('.questions').exists()).toBe(false);
  }
});

test('a double click on Retry sends one request, then the inbox loads again', async () => {
  let answer: (r: { ok: true; answer: { retried: number } }) => void = () => {};
  routes[RETRY] = () => new Promise((resolve) => { answer = resolve; });
  const card = await mountCard(stopped());
  const button = card.find('[data-retry]');
  await button.trigger('click');
  expect(button.attributes('disabled')).toBeDefined();
  (button.element as HTMLButtonElement).disabled = false;
  await button.trigger('click');
  answer({ ok: true, answer: { retried: 1 } });
  await flushPromises();
  expect(callsOf(RETRY)).toEqual([[{ target: 'score-pad', n: 1 }, {}]]);
  expect(lastToast()).toBe('#1 retry queued');
  expect(callsOf('GET /api/inbox')).toHaveLength(1);
});

test('a 409 shows its message as a toast and the inbox loads again', async () => {
  routes[RETRY] = () => ({ ok: false, status: 409, error: '#1 is not waiting for you' });
  const card = await mountCard(stopped());
  await card.find('[data-retry]').trigger('click');
  await flushPromises();
  expect(lastToast()).toBe('#1 is not waiting for you');
  expect(callsOf('GET /api/inbox')).toHaveLength(1);
});

test('Answer and retry opens the form; Post and retry sends the answer and closes it', async () => {
  const card = await mountCard(stopped());
  await card.find('[data-answer]').trigger('click');
  expect(card.findComponent(AnswerForm).props('issue')).toBe(1);
  await card.find('textarea').setValue('Use three columns.');
  await card.find('[data-post]').trigger('click');
  await flushPromises();
  expect(callsOf(RETRY)).toEqual([[{ target: 'score-pad', n: 1 }, { answer: 'Use three columns.' }]]);
  expect(lastToast()).toBe('Answer posted on #1 · retry queued');
  expect(card.findComponent(AnswerForm).exists()).toBe(false);
});

test('Post and retry with an empty answer refuses and marks the field', async () => {
  const card = await mountCard(stopped());
  await card.find('[data-answer]').trigger('click');
  await card.find('[data-post]').trigger('click');
  await flushPromises();
  expect(callsOf(RETRY)).toEqual([]);
  expect(card.find('textarea').attributes('aria-invalid')).toBe('true');
});

test('a ready card shows the issue body formatted, and never its raw html', async () => {
  const body = '## Goal\n\nFollow the **system** setting.\n\n<img src=x onerror=alert(1)>';
  const card = await mountCard({ kind: 'ready', item: makeReady(5, { body }) });
  expect(card.find('.detail h2').text()).toBe('Goal');
  expect(card.find('.detail strong').text()).toBe('system');
  expect(card.find('.detail img').exists()).toBe(false);
});

test('a ready card with a long body shows its first 600 characters, and the whole issue under a fold', async () => {
  const body = `${'a'.repeat(600)}${'b'.repeat(100)}\n\n**the end**`;
  const card = await mountCard({ kind: 'ready', item: makeReady(5, { body }) });
  expect(card.find('.detail').text()).toBe('a'.repeat(600));
  const more = card.find('details.more');
  expect(more.find('summary').text()).toBe('Whole issue');
  expect(more.find('.log').text()).toContain(`${'a'.repeat(600)}${'b'.repeat(100)}`);
  expect(more.find('.log strong').text()).toBe('the end');
});

test('a ready card with a body of 600 characters has no fold', async () => {
  const card = await mountCard({ kind: 'ready', item: makeReady(5, { body: 'a'.repeat(600) }) });
  expect(card.find('.detail').text()).toBe('a'.repeat(600));
  expect(card.find('details.more').exists()).toBe(false);
});

test('a compact ready card with a long body shows its start, without the fold', async () => {
  const card = await mountCard({ kind: 'ready', item: makeReady(5, { body: 'a'.repeat(700) }) }, true);
  expect(card.find('.detail').text()).toBe('a'.repeat(600));
  expect(card.find('details.more').exists()).toBe(false);
});

test('a ready card approves for implement or explore', async () => {
  const card = await mountCard({ kind: 'ready', item: makeReady(5, { title: 'Dark mode', body: 'Follow the system setting.', priority: 'high', effort: 'small' }) });
  expect(card.attributes('aria-label')).toBe('#5 ready');
  expect(head(card)).toBe('#5Dark mode ○ ready to approve');
  expect(card.find('.detail').text()).toBe('Follow the system setting.');
  expect(card.findAll('.ic-b .chip').map((c) => c.text())).toEqual(['high', 'small']);
  await card.find('[data-implement]').trigger('click');
  await flushPromises();
  expect(callsOf('POST /api/issues/:target/:n/approve')).toEqual([[{ target: 'score-pad', n: 5 }, { stage: 'implement' }]]);
  expect(lastToast()).toBe('#5 labelled agent:implement');
  await card.find('[data-explore]').trigger('click');
  await flushPromises();
  expect(callsOf('POST /api/issues/:target/:n/approve').at(-1)).toEqual([{ target: 'score-pad', n: 5 }, { stage: 'explore' }]);
});

test('a ready card puts the issue in the backlog', async () => {
  const card = await mountCard({ kind: 'ready', item: makeReady(5) });
  const button = card.find('[data-backlog]');
  expect(button.text()).toBe('Backlog');
  expect(button.attributes('title')).toBe('Label backlog: keep the issue open and out of Ready, to build later');
  await button.trigger('click');
  await flushPromises();
  expect(callsOf('POST /api/issues/:target/:n/backlog')).toEqual([[{ target: 'score-pad', n: 5 }, { backlog: true }]]);
  expect(lastToast()).toBe('#5 put in the backlog');
});

test('a backlog card takes the issue back to ready, and cannot approve it', async () => {
  const card = await mountCard({ kind: 'backlog', item: makeReady(5, { title: 'Dark mode', body: 'Follow the system setting.' }) });
  expect(card.attributes('aria-label')).toBe('#5 backlog');
  expect(head(card)).toBe('#5Dark mode ◌ in the backlog');
  expect(card.find('.detail').text()).toBe('Follow the system setting.');
  expect(card.find('[data-implement]').exists()).toBe(false);
  expect(card.find('[data-explore]').exists()).toBe(false);
  const button = card.find('[data-unbacklog]');
  expect(button.text()).toBe('Back to ready');
  expect(button.attributes('title')).toBe('Remove the backlog label: the issue is ready to approve again');
  routes['POST /api/issues/:target/:n/backlog'] = ok({ number: 5, backlog: false });
  await button.trigger('click');
  await flushPromises();
  expect(callsOf('POST /api/issues/:target/:n/backlog')).toEqual([[{ target: 'score-pad', n: 5 }, { backlog: false }]]);
  expect(lastToast()).toBe('#5 back to ready');
});

test('approve setup stays disabled until every file was scrolled to the end', async () => {
  const card = await mountCard({ kind: 'setup', item: makeSetup({ number: 7 }) });
  expect(card.attributes('aria-label')).toBe('#7 setup approval');
  const approve = () => card.find('[data-approve]');
  expect(approve().text()).toBe('Approve setup for a1b2c3d');
  expect(approve().attributes('disabled')).toBeDefined();
  expect(card.find('[data-approvehint]').text()).toBe('Read every file to the end first (0 of 2).');
  await scrollDiff(card.find('.df-b'), 200);
  expect(approve().attributes('disabled')).toBeDefined();
  expect(card.find('[data-approvehint]').text()).toBe('Read every file to the end first (1 of 2).');
  await card.findAll('.df-h')[1].trigger('click');
  await scrollDiff(card.findAll('.df-b')[1], 200);
  expect(approve().attributes('disabled')).toBeUndefined();
  expect(card.find('[data-approvehint]').text()).toBe('Setup runs on the next poll.');
  await approve().trigger('click');
  await flushPromises();
  expect(callsOf('POST /api/items/:target/:n/approve-setup')).toEqual([[{ target: 'score-pad', n: 7 }, { sha: SHA }]]);
  expect(lastToast()).toBe('Setup approved for a1b2c3d · runs on the next poll');
});

// The one link around the issue's number and title.
function expectIssueLink(card: Awaited<ReturnType<typeof mountCard>>, number: number, title: string) {
  const link = card.find('.ic-h a');
  expect(link.text()).toBe(`#${number}${title}`);
  expect(link.attributes()).toMatchObject({
    href: `https://github.com/acme/score-pad/issues/${number}`, target: '_blank', rel: 'noopener', title: 'Open the issue on GitHub in a new tab',
  });
}

test('the number and title of a compact stopped, a compact ready and a full stopped card link to the issue in a new tab', async () => {
  expectIssueLink(await mountCard(stopped(), true), 1, 'Keep scores after reload');
  expectIssueLink(await mountCard({ kind: 'ready', item: makeReady(5, { title: 'Dark mode' }) }, true), 5, 'Dark mode');
  expectIssueLink(await mountCard(stopped()), 1, 'Keep scores after reload');
});

test('a compact stopped card leaves out Details and GitHub; Answer and retry opens the form on the inbox page', async () => {
  await router.push('/live');
  const card = await mountCard(stopped({ stop: '🏭 **Factory stopped (implement).**\n\na\n\nb' }), true);
  expect(card.find('details').exists()).toBe(false);
  expect(card.findAll('a[target=_blank]')).toHaveLength(1);
  expectIssueLink(card, 1, 'Keep scores after reload');
  expect(card.text()).not.toContain('Open on GitHub');
  expect(card.findComponent(AnswerForm).exists()).toBe(false);
  await card.find('[data-answer]').trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/inbox');
  expect(useInboxStore().answering).toEqual(['score-pad#1']);
});

test('a compact setup card is a link to the inbox with its files and commit', async () => {
  const card = await mountCard({ kind: 'setup', item: makeSetup({ number: 7, files: ['package.json', '.npmrc'] }) }, true);
  expect(card.element.tagName).toBe('A');
  expect(card.attributes('href')).toBe('/inbox');
  expect(card.find('a a').exists()).toBe(false);
  expect(card.findAll('a[target=_blank]')).toHaveLength(0);
  expect(card.find('.files').text()).toBe('package.json · .npmrc · a1b2c3d');
  expect(callsOf('GET /api/items/:target/:n/setup-diff')).toEqual([]);
});

test('a ready card explains its chips and buttons on hover', async () => {
  const card = await mountCard({ kind: 'ready', item: makeReady(5, { priority: 'high', effort: 'small' }) });
  expect(card.findAll('.ic-b .chips .chip').map((c) => c.attributes('title'))).toEqual(['Priority: high', 'Effort: small']);
  expect(card.find('.ic-h .pill').attributes('title')).toBe('Nobody has picked a stage yet: choose Implement or Explore');
  expect(card.find('[data-implement]').attributes('title')).toBe('Label agent:implement: the factory writes a pull request');
  expect(card.find('[data-explore]').attributes('title')).toBe('Label agent:explore: an agent investigates and reports, no code change');
  expect(card.find('a[target=_blank]').attributes('title')).toBe('Open the issue on GitHub in a new tab');
});

test('a stopped card explains its stage, pill and buttons on hover', async () => {
  const card = await mountCard(stopped());
  expect(card.find('.ic-h .chip').attributes('title')).toBe('The stage the run stopped in');
  expect(card.find('.ic-h .pill').attributes('title')).toBe('The run stopped and waits for you');
  expect(card.find('[data-retry]').attributes('title')).toBe('Run the stopped stage again');
  expect(card.find('[data-answer]').attributes('title')).toBe('Write an answer on the issue, then run the stage again');
});

test('a setup card explains its pill and the approve button on hover', async () => {
  const card = await mountCard({ kind: 'setup', item: makeSetup({ number: 7 }) });
  expect(card.find('.ic-h .pill').attributes('title')).toBe('Protected files changed: setup waits for you to read and approve them');
  expect(card.find('[data-approve]').attributes('title')).toBe('Let setup run for this commit');
});

test('a compact setup card explains its pill on hover', async () => {
  const card = await mountCard({ kind: 'setup', item: makeSetup({ number: 7 }) }, true);
  expect(card.find('.ic-h .pill').attributes('title')).toBe('Protected files changed: setup waits for you to read and approve them');
});

test('a stopped card folds the explore write-up away, a compact one leaves it out', async () => {
  const card = await mountCard(stopped({ writeup: '## Use knip' }));
  expect(card.find('[data-writeup] summary').text()).toBe('Write-up');
  expect(card.find('[data-writeup] .log').text()).toContain('Use knip');
  expect((await mountCard(stopped({ writeup: '## Use knip' }), true)).find('[data-writeup]').exists()).toBe(false);
});

test("every action of a card names the item's own target", async () => {
  const other = { target: 'job-search', repo: 'acme/job-search' };
  await (await mountCard(stopped(other))).find('[data-retry]').trigger('click');
  await flushPromises();
  expect(callsOf(RETRY)).toEqual([[{ target: 'job-search', n: 1 }, {}]]);
  const ready = await mountCard({ kind: 'ready', item: makeReady(5, other) });
  await ready.find('[data-implement]').trigger('click');
  await flushPromises();
  expect(callsOf('POST /api/issues/:target/:n/approve')).toEqual([[{ target: 'job-search', n: 5 }, { stage: 'implement' }]]);
});

test('an action on #1 of one target leaves the card of #1 in another target free', async () => {
  routes[RETRY] = () => new Promise(() => {});
  const mine = await mountCard(stopped());
  const theirs = await mountCard(stopped({ target: 'job-search', repo: 'acme/job-search' }));
  await mine.find('[data-retry]').trigger('click');
  expect(mine.find('[data-retry]').attributes('disabled')).toBeDefined();
  expect(theirs.find('[data-retry]').attributes('disabled')).toBeUndefined();
});

test('opening the answer form on #1 of one target leaves it closed on #1 of another target', async () => {
  const mine = await mountCard(stopped());
  const theirs = await mountCard(stopped({ target: 'job-search', repo: 'acme/job-search' }));
  await mine.find('[data-answer]').trigger('click');
  expect(mine.findComponent(AnswerForm).exists()).toBe(true);
  expect(theirs.findComponent(AnswerForm).exists()).toBe(false);
});
