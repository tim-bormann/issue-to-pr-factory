// The cockpit's Stats over a period: pull requests, stops, cost, rework, and machine time against the owner's waits.
// Times are built in local time, as the days and weeks are, so the tests hold in any time zone.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { statsOf, statsOfAll } from '../lib/stats-data.mjs';
import { stopped, reasons, rework } from '../lib/comments.mjs';
import { config } from './fixtures/config.mjs';

const cfg = { ...config, repo: 'me/web' };
const MIN = 60_000, HOUR = 60 * MIN;
/** November 2026, local time: Sunday the 1st is in ISO week 44, Monday the 2nd starts week 45. */
const at = (d, h = 0, m = 0) => new Date(2026, 10, d, h, m).getTime();
const iso = (ms) => new Date(ms).toISOString();

const pr = (number, issue, opened, { state = 'open', merged = false, draft = false, repo = 'me/web', ref = `factory/issue-${issue}` } = {}) =>
  ({ number, ref, repo, state, merged, at: iso(opened), mergedAt: merged ? iso(opened + HOUR) : null, title: `#${number}`, body: '', draft, author: cfg.owner });
const run = (issue, stage, from, minutes, costUsd) => ({
  issue, index: 1, startedAt: from, endedAt: from + minutes * MIN, nextAt: null, stage, steps: [],
  sessions: [{ name: stage, seq: 1, at: from + MIN, usage: { costUsd, durationMs: MIN }, confidence: null }],
  usage: { costUsd },
});

const prs = [
  pr(19, 6, at(1) - 2 * 24 * HOUR, { state: 'closed', merged: true }), // Oct 30: before the period
  pr(20, 7, at(2, 10, 30), { state: 'closed', merged: true }),
  pr(23, 10, at(2, 11), { state: 'closed' }),
  pr(21, 8, at(4, 9)),
  pr(22, 9, at(4, 10), { draft: true }),
  pr(30, null, at(3, 9), { ref: 'feature-x' }), // not a factory branch
  pr(31, 12, at(3, 9), { repo: 'mallory/web' }), // a fork
];
const runs = [
  run(6, 'implement', at(1) - 2 * 24 * HOUR, 10, 9), // Oct 30: before the period
  run(7, 'implement', at(2, 10), 20, 1.5),
  { ...run(7, 'review', at(3, 9), 10, 0.5), index: 2 },
  run(10, 'implement', at(2, 10, 40), 10, 0.75),
  run(11, 'explore', at(3, 12), 30, 1),
  run(8, 'implement', at(4, 8), 45, 2),
  run(9, 'implement', at(4, 9, 50), 5, 0.25),
];
const comments = [
  { author: cfg.owner, body: stopped('explore', reasons.noChanges(), cfg.states.needsHuman), at: iso(at(3, 12, 31)), on: 11 },
  { author: cfg.owner, body: stopped('implement', reasons.draft('https://github.com/me/web/pull/22', '- package.json'), cfg.states.needsHuman), at: iso(at(4, 10, 1)), on: 9 },
  { author: cfg.owner, body: stopped('explore', reasons.noChanges(), cfg.states.needsHuman), at: iso(at(1) - 24 * HOUR), on: 6 }, // before the period
  { author: cfg.owner, body: rework('Renamed.'), at: iso(at(4, 11)), on: 22 }, // on #9's pull request
  { author: 'mallory', body: rework('Not the owner.'), at: iso(at(4, 11)), on: 21 },
];
const waits = [
  { issue: 7, from: at(1) - 12 * HOUR, to: at(2, 12) }, // started before the period
  { issue: 22, from: at(4, 10), to: null }, // still waiting
  { issue: 6, from: at(1) - 48 * HOUR, to: at(1) - 24 * HOUR }, // over before the period
];
const since = at(1), now = at(4, 12);
const stats = (o = {}) => statsOf({ prs, comments, runs, waits, cfg, since, until: now, now, ...o });

describe('statsOf', () => {
  test('totals count the period only: pull requests, merged, stops, cost, and the median time from the run to its pull request', () => {
    assert.deepEqual(stats().totals, { pullRequests: 4, merged: 1, stops: 2, costUsd: 6, medianToPrMs: 25 * MIN });
  });

  test("pull requests another factory's bot opened do not count", () => {
    const theirs = prs.map((p) => ({ ...p, author: 'tim-factory' }));
    assert.deepEqual(stats({ prs: theirs }).totals, { pullRequests: 0, merged: 0, stops: 2, costUsd: 6, medianToPrMs: null });
  });

  test('the median time to a pull request of an odd count is the middle one', () => {
    assert.equal(stats({ prs: prs.filter((p) => p.number !== 23) }).totals.medianToPrMs, 30 * MIN);
  });

  test('the median time to a pull request is null with no pull request, and leaves out one with no run before it', () => {
    assert.equal(stats({ prs: [] }).totals.medianToPrMs, null);
    assert.equal(stats({ prs: [pr(40, 40, at(3))] }).totals.medianToPrMs, null);
    assert.equal(stats({ prs: [pr(41, 7, at(2, 9))] }).totals.medianToPrMs, null); // opened before #7's first run started
  });

  test('pull requests by the day they were opened, every day of the period, an open draft apart from the open ones', () => {
    assert.deepEqual(stats().pullRequestsByDay, [
      { day: '2026-11-01', merged: 0, open: 0, draft: 0, closedUnmerged: 0 },
      { day: '2026-11-02', merged: 1, open: 0, draft: 0, closedUnmerged: 1 },
      { day: '2026-11-03', merged: 0, open: 0, draft: 0, closedUnmerged: 0 },
      { day: '2026-11-04', merged: 0, open: 1, draft: 1, closedUnmerged: 0 },
    ]);
  });

  test('stops by cause, most first, in the period', () => {
    assert.deepEqual(stats().stopsByCause, [{ label: 'no changes', count: 1 }, { label: 'protected files (draft)', count: 1 }]);
  });

  test("cost by the day of each session, every day of the period", () => {
    assert.deepEqual(stats().costByDay, [
      { day: '2026-11-01', costUsd: 0 }, { day: '2026-11-02', costUsd: 2.25 },
      { day: '2026-11-03', costUsd: 1.5 }, { day: '2026-11-04', costUsd: 2.25 },
    ]);
  });

  test('rework: of the issues run in the period, those with two implement or review runs, or a rework comment on the issue or its pull request', () => {
    assert.deepEqual(stats().rework, { issues: 5, reworked: 2 });
  });

  test("time by ISO week: the runs' spans, and the waits clipped to the period, an open one up to now, and the items that waited", () => {
    assert.deepEqual(stats().timeByWeek, [
      { week: '2026-W44', machineMs: 0, waitingMs: at(2) - at(1), waitingItems: 1 },
      { week: '2026-W45', machineMs: 120 * MIN, waitingMs: 12 * HOUR + 2 * HOUR, waitingItems: 2 },
    ]);
  });

  test('waits that overlap count their covered time once, however many items wait; so do runs that overlap', () => {
    const r = stats({
      waits: [{ issue: 1, from: at(2, 10), to: at(2, 14) }, { issue: 2, from: at(2, 12), to: at(2, 16) }, { issue: 3, from: at(2, 11), to: at(2, 13) },
        { issue: 1, from: at(3, 10), to: at(3, 11) }],
      runs: [run(1, 'implement', at(3, 9), 60, 1), run(2, 'implement', at(3, 9, 30), 60, 1), run(3, 'implement', at(3, 9, 40), 10, 1)],
    });
    assert.deepEqual(r.timeByWeek[1], { week: '2026-W45', machineMs: 90 * MIN, waitingMs: 7 * HOUR, waitingItems: 3 });
  });

  test("only this factory's items' waits count: an issue it ran, an item it stopped, or its pull request; not another factory's", () => {
    const theirStop = { author: 'tim-factory', body: stopped('implement', 'Not done.', cfg.states.needsHuman), at: iso(at(2, 9)), on: 50 };
    const r = stats({
      comments: [...comments, theirStop, { author: cfg.owner, body: stopped('gate', 'Unclear.', cfg.states.needsHuman), at: iso(at(2, 9)), on: 51 }],
      waits: [
        { issue: 7, from: at(2, 10), to: at(2, 11) }, // it ran #7
        { issue: 51, from: at(2, 12), to: at(2, 13) }, // it stopped #51 before any run
        { issue: 22, from: at(2, 14), to: at(2, 15) }, // its pull request
        { issue: 50, from: at(2, 16), to: at(2, 20) }, // another factory's stop
        { issue: 52, from: at(2, 16), to: at(2, 20) }, // labelled by hand, never the factory's
        { issue: 31, from: at(2, 16), to: at(2, 20) }, // a fork's pull request
      ],
    });
    assert.deepEqual(r.timeByWeek[1], { week: '2026-W45', machineMs: 120 * MIN, waitingMs: 3 * HOUR, waitingItems: 3 });
  });

  test('a week never has more than a week of waiting, however many items wait all of it', () => {
    const from = at(2), until = at(9);
    const many = Array.from({ length: 40 }, (_, i) => ({ issue: i + 1, from: from - HOUR, to: null }));
    // Each item is this factory's: it stopped there.
    const stops = many.map((w) => ({ author: cfg.owner, body: stopped('implement', 'Not done.', cfg.states.needsHuman), at: iso(from - HOUR), on: w.issue }));
    const r = stats({ waits: many, runs: [], comments: stops, until, now: until });
    assert.deepEqual(r.timeByWeek[1], { week: '2026-W45', machineMs: 0, waitingMs: until - from, waitingItems: 40 });
  });

  test('a wait that goes on after the period is clipped at its end', () => {
    const r = stats({ waits: [{ issue: 22, from: at(4, 10), to: null }], until: at(4, 11), now });
    assert.deepEqual(r.timeByWeek.map((w) => w.waitingMs), [0, HOUR]);
  });

  test('weeks across the new year follow ISO week years', () => {
    const r = stats({ since: new Date(2026, 11, 28).getTime(), until: new Date(2027, 0, 4, 1).getTime(), now: new Date(2027, 0, 4, 1).getTime() });
    assert.deepEqual(r.timeByWeek.map((w) => w.week), ['2026-W53', '2027-W01']);
    assert.equal(r.costByDay.length, 8);
    assert.equal(r.costByDay.at(-1).day, '2027-01-04');
  });

  test('a period with nothing has zeros on every day', () => {
    const r = statsOf({ prs: [], comments: [], runs: [], waits: [], cfg, since, until: now, now });
    assert.deepEqual(r.totals, { pullRequests: 0, merged: 0, stops: 0, costUsd: 0, medianToPrMs: null });
    assert.deepEqual(r.costByDay.map((d) => d.costUsd), [0, 0, 0, 0]);
    assert.deepEqual(r.stopsByCause, []);
    assert.deepEqual(r.rework, { issues: 0, reworked: 0 });
  });
});

describe('statsOfAll', () => {
  const api = { ...config, repo: 'me/api' };
  // The same factory in two repos: #7 in each, run at the same time, its pull request 30 minutes after in one, an hour in the other.
  const part = (target, c, toPr) => ({
    target, cfg: c,
    prs: [{ ...pr(20, 7, at(2, 10, 0) + toPr * MIN, { repo: c.repo }) }],
    comments: [{ author: c.owner, body: stopped('explore', reasons.noChanges(), c.states.needsHuman), at: iso(at(2, 12)), on: 7 }],
    runs: [run(7, 'implement', at(2, 10), 20, 1)],
    waits: [{ issue: 7, from: at(2, 12), to: at(2, 14) }],
  });
  const both = statsOfAll([part('web', cfg, 30), part('api', api, 60)], { since, until: now, now });

  test('counts add up over the targets: pull requests, stops, cost, by day and by cause', () => {
    assert.deepEqual([both.totals.pullRequests, both.totals.stops, both.totals.costUsd], [2, 2, 2]);
    assert.deepEqual(both.pullRequestsByDay[1], { day: '2026-11-02', merged: 0, open: 2, draft: 0, closedUnmerged: 0 });
    assert.deepEqual(both.stopsByCause, [{ label: 'no changes', count: 2 }]);
    assert.equal(both.costByDay[1].costUsd, 2);
  });

  test('the median time to a pull request is the median of every target\'s, not a sum', () => {
    assert.equal(both.totals.medianToPrMs, 45 * MIN);
  });

  test('covered time is worked out together: two runs or waits at the same time in two targets count once', () => {
    assert.deepEqual(both.timeByWeek[1], { week: '2026-W45', machineMs: 20 * MIN, waitingMs: 2 * HOUR, waitingItems: 2 });
  });

  test('issues are told apart by target and number: #7 in two targets is two issues', () => {
    assert.deepEqual(both.rework, { issues: 2, reworked: 0 });
  });

  test('one target gives what statsOf gives', () => {
    assert.deepEqual(statsOfAll([{ target: 'web', prs, comments, runs, waits, cfg }], { since, until: now, now }), stats());
  });
});
