// Decides whether an open issue is ready for the owner to approve for the factory. Pure: no I/O.
import { waitsFor } from './eligibility.mjs';

/** The label that keeps an open issue out of the ready list, to build later. Not a factory label: no stage starts or stops on it. */
export const BACKLOG = 'backlog';

/**
 * What holds an open issue back from being built now.
 * @param {{ number: number, body: string, labels: string[], blockedBy: { number: number, repo: string, open: boolean }[],
 *   subIssues: { total: number, completed: number }, pullRequests: { number: number, open: boolean }[] }} issue
 * @param {{ repo: string, triggers: Record<string, string>, states: Record<string, string> }} cfg
 * @param {number[]} openIssues the repo's open issue numbers
 * @returns {string | null} the reason, such as `waits for #3`; null when it is ready
 */
export function readiness(issue, cfg, openIssues) {
  const factoryLabels = [...Object.values(cfg.triggers), ...Object.values(cfg.states)];
  const label = issue.labels.find((l) => factoryLabels.includes(l));
  if (label) return `has ${label}`;
  if (issue.labels.includes(BACKLOG)) return 'in the backlog';
  const waits = waitsFor(issue, cfg, openIssues);
  if (waits.length) return `waits for ${waits.join(', ')}`;
  const openSubIssues = issue.subIssues.total - issue.subIssues.completed;
  if (openSubIssues > 0) return `has ${openSubIssues} open sub-issue${openSubIssues === 1 ? '' : 's'}`;
  const pr = issue.pullRequests.find((p) => p.open);
  if (pr) return `has an open pull request: #${pr.number}`;
  return null;
}

const PRIORITY = ['Urgent', 'High', 'Medium', 'Low'];
const EFFORT = ['Low', 'Medium', 'High'];
const rank = (order, value) => { const at = order.indexOf(value); return at < 0 ? order.length : at; };

/**
 * Where a priority comes in the build order: 0 for Urgent, higher for lower priorities.
 * @param {string | null} priority
 * @returns {number} the count of known priorities for a missing or unknown one, so it comes last
 */
export const priorityRank = (priority) => rank(PRIORITY, priority);

/**
 * The ready issues in the order to build them: priority Urgent to Low, then Effort Low to High, then the lower number.
 * A missing or unknown value comes after every known one.
 * @template {{ number: number, priority: string | null, effort: string | null }} T
 * @param {T[]} issues
 * @returns {T[]} a sorted copy; the given list is left as it is
 */
export function sortReady(issues) {
  return [...issues].sort((a, b) => rank(PRIORITY, a.priority) - rank(PRIORITY, b.priority)
    || rank(EFFORT, a.effort) - rank(EFFORT, b.effort) || a.number - b.number);
}
