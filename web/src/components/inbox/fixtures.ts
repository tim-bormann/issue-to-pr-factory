// Inbox entries for the tests, with every field set; pass the fields a test cares about.
import { vi } from 'vitest';
import type { Inbox, Queued, Ready, Setup, Stopped } from '../../types';

export const SHA = 'a1b2c3d'.padEnd(40, '0');

/** The target every entry is in, unless a test says otherwise, and its repo. */
export const TARGET = { target: 'score-pad', repo: 'acme/score-pad' };

/** A stopped issue whose check failed. @param over the fields to change @returns the entry */
export function makeStopped(over: Partial<Stopped> = {}): Stopped {
  return {
    ...TARGET, number: 1, kind: 'issue', title: 'An issue', url: 'https://github.com/acme/score-pad/issues/1', body: '',
    stop: '🏭 **Factory stopped (implement).** `npm test` failed when the factory ran the checks:\n\nexpected 1, got 2',
    answers: [], worktree: null, label: 'a check failed', at: '2026-12-03T10:00:00Z', stage: 'implement', confidence: null,
    needs: null, reworks: 0, draft: false, blockers: null, writeup: null, detail: 'expected 1, got 2', more: null, ...over,
  };
}

/** An open issue ready to approve. @param number the issue @param over the fields to change @returns the entry */
export function makeReady(number: number, over: Partial<Ready> = {}): Ready {
  return { ...TARGET, number, title: `Issue ${number}`, url: `https://github.com/acme/score-pad/issues/${number}`, priority: null, effort: null, body: '', ...over };
}

/** A labelled issue the factory takes next. @param number the issue @param over the fields to change @returns the entry */
export function makeQueued(number: number, over: Partial<Queued> = {}): Queued {
  return { ...TARGET, number, title: `Issue ${number}`, url: `https://github.com/acme/score-pad/issues/${number}`, stage: 'implement', priority: null,
    effort: null, waitsFor: [], slot: number, ...over };
}

/** A stop before setup on package.json at SHA. @param over the fields to change @returns the entry */
export function makeSetup(over: Partial<Setup> = {}): Setup {
  return { ...makeStopped({ label: 'protected files (before setup)', ...over }), sha: SHA, files: ['package.json'], ...over };
}

/** An inbox. @param over the lists to set @returns the inbox */
export function makeInbox(over: Partial<Inbox> = {}): Inbox {
  return { stopped: [], ready: [], backlog: [], setup: [], queued: [], open: {}, failed: [], ...over };
}

/** A setup diff of two protected files, package.json then .npmrc. */
export const DIFF = `diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -6,3 +6,4 @@ scripts
   "scripts": {
-    "test": "node --test",
+    "test": "node --test --coverage",
+    "e2e": "playwright test",
   },
diff --git a/.npmrc b/.npmrc
--- /dev/null
+++ b/.npmrc
@@ -0,0 +1 @@
+registry=https://example.org
`;

/**
 * Scrolls a diff's body as far as `top`, in a box of 100 px showing 300 px of lines, and tells the page.
 * @param el the diff's body
 * @param top how far it is scrolled; 200 is the end
 */
export async function scrollDiff(el: { element: Element; trigger(e: string): Promise<void> }, top: number) {
  Object.defineProperties(el.element, {
    scrollHeight: { configurable: true, value: 300 },
    clientHeight: { configurable: true, value: 100 },
    scrollTop: { configurable: true, value: top },
  });
  await el.trigger('scroll');
}

/** What a fake call() answers for each route key, like `'GET /api/inbox'`; a test may change one. */
export type Routes = Record<string, () => unknown>;

/** A route's ok answer. @param answer what it answers @returns the route's fake */
export const ok = (answer: unknown) => () => ({ ok: true, answer });

/**
 * Makes a mocked call() answer from `routes`; a route it has no answer for throws.
 * @param call the mocked call
 * @param routes the answers, read at each call
 * @returns the calls of one route so far, each as its [params, body]
 */
export function fakeCall(call: unknown, routes: Routes): (route: string) => unknown[][] {
  const fn = vi.mocked(call as (route: string, ...rest: unknown[]) => Promise<unknown>);
  fn.mockReset().mockImplementation(async (route) => {
    const answer = routes[route];
    if (!answer) throw new Error(`no fake answer for ${route}`);
    return answer();
  });
  return (route) => fn.mock.calls.filter((c) => c[0] === route).map((c) => c.slice(1));
}
