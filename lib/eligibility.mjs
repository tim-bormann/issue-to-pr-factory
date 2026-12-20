// Decides whether the factory may act on an item. Pure: no I/O.
import { issueOfBranch } from './names.mjs';
import { same } from './text.mjs';
import { isTrusted } from './accounts.mjs';

const STAGE_ORDER = ['merge', 'review', 'implement', 'explore'];
const skip = (reason) => ({ action: 'skip', reason });

// The issues an issue waits for: one "- #n" per line under "## Depends on", up to the next heading.
function dependsOn(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+depends on\s*$/i.test(l.trim()));
  if (start < 0) return [];
  const numbers = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#/.test(l.trim())) break;
    const m = /^[-*]\s+#(\d+)$/.exec(l.trim());
    if (m && !numbers.includes(Number(m[1]))) numbers.push(Number(m[1]));
  }
  return numbers;
}

/**
 * What an issue waits for: the open issues under "## Depends on", then its open blocked-by links.
 * @param {{ number: number, body?: string, blockedBy?: { number: number, repo: string, open: boolean }[] }} item
 * @param {{ repo: string }} cfg
 * @param {number[] | null} [openIssues] the repo's open issue numbers; null means every dependency counts as open
 * @returns {string[]} `#n` for this repo, `owner/repo#n` for another; empty when it waits for nothing
 */
export function waitsFor(item, cfg, openIssues = null) {
  const open = openIssues ? new Set(openIssues) : null;
  const names = dependsOn(item.body).filter((n) => n !== item.number && (!open || open.has(n))).map((n) => `#${n}`);
  for (const b of item.blockedBy ?? []) {
    const name = same(b.repo, cfg.repo) ? `#${b.number}` : `${b.repo}#${b.number}`;
    if (b.open && name !== `#${item.number}` && !names.includes(name)) names.push(name);
  }
  return names;
}

// openIssues: the numbers of the repo's open issues. Without them (the lookup failed) every dependency counts as open.
export function classify(item, cfg, openIssues = null) {
  const states = Object.values(cfg.states);
  if (item.labels.some((l) => states.includes(l))) return skip('has a state label');

  const stage = STAGE_ORDER.find((s) => item.labels.includes(cfg.triggers[s]));
  if (!stage) return skip('no trigger label');
  const trigger = cfg.triggers[stage];

  if (stage === 'review' || stage === 'merge') {
    if (item.kind !== 'pr') return skip(`${trigger} only applies to pull requests`);
    if (!same(item.headRepo, cfg.repo) || issueOfBranch(item.headRef) === null)
      return skip('not a factory pull request');
  } else if (item.kind !== 'issue') {
    return skip(`${trigger} only applies to issues`);
  }

  const events = item.labelEvents.filter((e) => e.label === trigger);
  if (!events.length) return skip('no record of who applied the label');
  const latest = events.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a));
  // Trusted: the approvers, and the factory's own bot (explore adds agent:implement itself).
  if (!isTrusted(latest.actor, cfg)) return skip('label was not applied by an approver');

  if (item.kind === 'issue' && !isTrusted(item.author, cfg) && item.bodyEditedAt &&
      Date.parse(item.bodyEditedAt) >= Date.parse(latest.at)) // same second: may be after; park
    return { action: 'park', reason: 'issue text was edited after it was approved' };
  // The title goes into every prompt too, and the rename names who did it.
  if (item.kind === 'issue' && (item.renames ?? []).some((r) => !isTrusted(r.actor, cfg) && Date.parse(r.at) >= Date.parse(latest.at)))
    return { action: 'park', reason: 'issue title was changed after it was approved' };

  if (item.kind === 'issue') {
    const waits = waitsFor(item, cfg, openIssues);
    if (waits.length) return { ...skip(`waits for ${waits.join(', ')}`), waitsFor: waits };
  }

  return { action: 'run', stage };
}

// What an agent is allowed to see of an item: title, body, and the approvers' own comments.
export function promptInput(item, cfg, sinceIso = null) {
  const since = sinceIso ? Date.parse(sinceIso) : -Infinity;
  return {
    title: item.title,
    body: item.body,
    comments: item.comments
      // The factory's own comments start with 🏭 and are not requests; without a bot, gh posts them as the owner.
      .filter((c) => isTrusted(c.author, cfg) && !c.body.startsWith('🏭') && Date.parse(c.at) > since)
      .map((c) => c.body),
  };
}
