// What the factory reads back from an item's comments: which are the owner's, the last stop and the last push
// (GLOSSARY), write-ups, setup approvals, the linked pull request. lib/comments.mjs writes them; the markers read
// here come from there. Pure: no I/O.
import { isApprover, isBot } from './accounts.mjs';
import {
  MARK, STOPPED, DID_NOT_START, NO_NEW_COMMENTS, STOP_REASONS, WRITEUP_HEADING, REWORK, PULL_REQUEST, merged, CHECKS_FIXED,
  AUTO_MERGE, ON_PULL, MERGED_BY_AUTO_MERGE, WAIT, approveSetup, reasons, BEFORE_SETUP, SCORES, SECTIONS, ANSWER_LINE,
  NO_QUESTIONS,
} from './comments.mjs';

/** @typedef {{ author: string, body: string, at: string }} Comment */
/** @import { Who } from './accounts.mjs' */

const starts = (body, marker) => String(body).startsWith(marker);

/**
 * Whether a comment is the factory's own. Without a bot gh posts them as the owner; this tells them from the owner's own words.
 * @param {string} body
 * @returns {boolean}
 */
export const isFactory = (body) => starts(body, MARK);

/**
 * Whether a comment is one of the factory's stops: it stopped, or it did not start.
 * @param {string} body
 * @returns {boolean}
 */
export const isStop = (body) => starts(body, STOPPED) || starts(body, DID_NOT_START);

/**
 * Whether stats counts a stop: a stop, but not a park for want of new comments.
 * @param {string} body
 * @returns {boolean}
 */
export const isCountedStop = (body) => isStop(body) && !String(body).includes(NO_NEW_COMMENTS);

/**
 * Whether a comment is the factory's answer to a rework.
 * @param {string} body
 * @returns {boolean}
 */
export const isRework = (body) => starts(body, REWORK);

/**
 * Whether a comment is an explore write-up.
 * @param {string} body
 * @returns {boolean}
 */
export const isWriteup = (body) => starts(body, WRITEUP_HEADING);

/**
 * Whether a comment says a rework or merge run pushed: a rework, a check fix or a base merge.
 * @param {string} body
 * @returns {boolean}
 */
export const isPushed = (body) => isRework(body) || starts(body, CHECKS_FIXED) || String(body) === merged;

/**
 * Whether a comment is the factory's wait for the usage limit.
 * @param {string} body
 * @returns {boolean}
 */
export const isUsageLimitWait = (body) => starts(body, WAIT);

// The stop heading, `🏭 **Factory stopped (<stage>).**`, on the comment's first line. The stage is anything
// up to the last `).**` on that line, so it reads back every stage comments.stopped can write.
const HEADING = new RegExp(`^${STOPPED.replace(/[*()]/g, '\\$&')} \\(([^\\n]+)\\)\\.\\*\\*`);

/**
 * The stage a stop comment names in its heading, `(<stage>)`.
 * @param {string} body
 * @returns {string | null} null for a stop that did not start, or any other comment
 */
export const stoppedStage = (body) => HEADING.exec(String(body))?.[1] ?? null;

/**
 * A stop comment's short label, the one stats counts it by. The reason is the paragraph after the heading.
 * @param {string} body
 * @returns {string} `other: ` and the reason's first 60 characters when no label matches
 */
export function stopLabel(body) {
  const text = String(body).split(/\n\s*\n/)[1]?.trim() ?? '';
  const hit = STOP_REASONS.find(({ match }) => match.test(text));
  return hit ? hit.label : `other: ${text.replace(/\s+/g, ' ').slice(0, 60)}`;
}

/**
 * What the owner reads of a stop: the reason's first paragraph, and the whole reason after the heading when it says more.
 * @param {string | null} stop the stop comment; null for a label set by hand
 * @returns {{ detail: string, more: string | null }} the whole text as the detail for a stop with nothing after its heading
 */
export function reasonOf(stop) {
  if (stop === null) return { detail: 'The label was set by hand.', more: null };
  // The first paragraph is the heading, as stopLabel reads it.
  const parts = stop.trim().split(/\n\s*\n/).slice(1);
  if (!parts.length) return { detail: stop.trim(), more: null };
  return { detail: parts[0], more: parts.length > 1 ? parts.join('\n\n') : null };
}

/**
 * The link a factory pull request comment names.
 * @param {string} body
 * @returns {string | null} null for any other comment
 */
export const pullRequestOf = (body) => (starts(body, PULL_REQUEST) ? String(body).slice(PULL_REQUEST.length).trim().split(/\s/)[0] : null);

/**
 * The pull request number an Auto-merge comment on an issue names.
 * @param {string} body
 * @returns {number | null} null for any other comment, the one on the pull request itself too
 */
export function autoMergedPull(body) {
  const [first, , text = ''] = String(body).split('\n');
  const m = first === AUTO_MERGE ? /\/pull\/(\d+) was handed to auto-merge/.exec(text) : null;
  return m ? Number(m[1]) : null;
}

/**
 * The scores a "not clear enough" stop names. Only that stop has them; another stop may quote the same words in its output.
 * @param {string} body
 * @returns {{ confidence: number | null, needs: number | null }} both null for any other comment
 */
export function scoresOf(body) {
  const m = stopLabel(body) === reasons.notClear.label ? SCORES.exec(String(body)) : null;
  return m ? { confidence: Number(m[1]), needs: Number(m[2]) } : { confidence: null, needs: null };
}

/**
 * Whether a stop is a draft: its pull request was pushed as a draft because it changes files the owner should check.
 * @param {string} body
 * @returns {boolean}
 */
export const isDraftStop = (body) => stopLabel(body) === reasons.draft.label;

/**
 * Whether a stop is before setup: the branch changes protected files, so setup did not run with network on it.
 * @param {string} body
 * @returns {boolean}
 */
export const isBeforeSetupStop = (body) => stopLabel(body) === BEFORE_SETUP.label;

// The text under a section heading such as `Questions:`, or '' when the stop has no such section.
// It ends at the next heading the stop writes, not at a blank line: an item may hold blank lines.
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NEXT_HEADING = new RegExp(`\n\n(?:(?:${[SECTIONS.wrongClaims, SECTIONS.questions, SECTIONS.missing].map(literal).join('|')})\n\n|${literal(ANSWER_LINE)})`);
const sectionOf = (stop, heading) => {
  const at = stop.indexOf(`\n\n${heading}\n\n`);
  if (at < 0) return '';
  const rest = stop.slice(at + heading.length + 4);
  const end = rest.search(NEXT_HEADING);
  return end < 0 ? rest : rest.slice(0, end);
};
// One entry per `- ` line; a later line of the same item (indented) is not shown.
const itemsOf = (text) => [...text.matchAll(/^- (.+)$/gm)].map((m) => m[1].trim());

/**
 * What else blocked a not-clear stop besides its confidence: its contradictions, the claims the code does not support,
 * the scores of 1, and the text of each question it asks (first line, without its lettered options).
 * @param {string} body
 * @returns {{ contradictions: string[], wrongClaims: string[], low: string[], questions: string[] } | null}
 *   null for any other stop; an older not-clear stop without scores has no `low`
 */
export function blockersOf(body) {
  const stop = String(body);
  if (stopLabel(stop) !== reasons.notClear.label) return null;
  const s = SCORES.exec(stop);
  const low = s ? ['clarity', 'size', 'checkable'].filter((_, i) => Number(s[i + 3]) === 1) : [];
  // Coded options are indented, so only the questions themselves start a line with `N. ` or `- `.
  const questions = [...sectionOf(stop, SECTIONS.questions).matchAll(/^(\d+\. |- )(.*)$/gm)]
    .filter((m) => m[0] !== NO_QUESTIONS).map((m) => m[2].trim());
  return {
    contradictions: itemsOf(sectionOf(stop, SECTIONS.contradictions)),
    wrongClaims: itemsOf(sectionOf(stop, SECTIONS.wrongClaims)),
    low, questions,
  };
}

/**
 * The files a protected-files stop lists, one per list line, as a draft or before-setup stop names them.
 * @param {string} body
 * @returns {string[]} every list line of any other stop
 */
export const filesOf = (body) => [...String(body).matchAll(/^- (.+)$/gm)].map((m) => m[1]);

// The setup approval line, with the full sha. Agents cannot post comments, and factory comments quote it, so only
// the owner's own comments approve; a stop before setup quotes it for the owner to copy.
const APPROVAL = `^${approveSetup('([0-9a-f]{40})')}[ \\t]*\\r?$`;

/**
 * The sha of the first setup approval line a comment holds, as a stop before setup quotes it.
 * @param {string} body
 * @returns {string | null} the full sha; null when no line is a whole approval
 */
export const shaOf = (body) => new RegExp(APPROVAL, 'm').exec(String(body))?.[1] ?? null;

/** @type {<C extends Comment>(comments: C[]) => C | undefined} */
const newest = (comments) => comments.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);

/**
 * What an item's comments tell: the factory's comments are the bot's 🏭 ones, the person's own words are the
 * approvers' other comments. Without a bot gh posts the factory's comments as the owner.
 * @template {Comment} C
 * @param {C[]} comments any order; the lists keep it
 * @param {Who} who the owner's login (owner, approver and bot at once), or the settings with owner, bot and approvers;
 *   logins match in any case
 * @returns {{ byOwner: C[], factory: C[], own: C[], lastPush: () => string | null, lastStop: () => string,
 *   lastNotClear: (before?: string | null) => string, lastWriteup: () => string, setupApprovals: () => string[],
 *   pullRequest: () => string | null, awaitsMergedComment: () => boolean }}
 *   a reader over the comments: the factory's and the approvers' together (`byOwner`), the factory's (`factory`),
 *   the approvers' own words (`own`), and functions that answer the last push, last stop, last not-clear stop,
 *   last write-up, setup approvals, linked pull request and whether a merged comment is still owed
 */
export function thread(comments, who) {
  const isFactoryOf = (c) => isBot(c.author, who) && isFactory(c.body);
  const isOwn = (c) => isApprover(c.author, who) && !isFactory(c.body);
  const byOwner = comments.filter((c) => isFactoryOf(c) || isOwn(c));
  const factory = byOwner.filter(isFactoryOf);
  const own = byOwner.filter(isOwn);
  const stops = factory.filter((c) => starts(c.body, STOPPED));

  /** When the last push was: the newest factory comment that is not a stop or a wait. GitHub sets that time and agents cannot post comments, unlike a commit date. @returns {string | null} ISO; null when there is none */
  const lastPush = () => newest(factory.filter((c) => !isStop(c.body) && !isUsageLimitWait(c.body)))?.at ?? null;

  return {
    /** The factory's comments and the approvers' own words, in their order. */
    byOwner,
    /** The factory's comments. */
    factory,
    /** The approvers' own words: their comments that are not the factory's. */
    own,
    lastPush,

    /** The newest stop not older than the last push, a "no new comments" park left out. @returns {string} '' when there is none */
    lastStop() {
      const since = lastPush(), from = since ? Date.parse(since) : -Infinity;
      return newest(stops.filter((c) => !c.body.includes(NO_NEW_COMMENTS) && Date.parse(c.at) >= from))?.body ?? '';
    },

    /**
     * The newest not-clear stop, older than `before` when given: the questions a reply like `1a` answers.
     * @param {string | null} [before] only stops older than this time count
     * @returns {string} '' when there is none
     */
    lastNotClear(before = null) {
      const until = before ? Date.parse(before) : Infinity;
      return newest(stops.filter((c) => reasons.notClear.match.test(c.body) && Date.parse(c.at) < until))?.body ?? '';
    },

    /** The newest explore write-up, without its heading line. @returns {string} '' when there is none */
    lastWriteup() {
      const w = newest(factory.filter((c) => isWriteup(c.body)));
      return w ? w.body.slice(WRITEUP_HEADING.length).trim() : '';
    },

    /** The commits an approver approved setup for (ADR 0007), as full shas. @returns {string[]} */
    setupApprovals: () => own.flatMap((c) => [...String(c.body).matchAll(new RegExp(APPROVAL, 'gm'))].map((m) => m[1])),

    /** The link the newest pull request comment names. @returns {string | null} null when there is none */
    pullRequest: () => factory.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((c) => pullRequestOf(c.body)).filter(Boolean).at(-1) ?? null,

    /**
     * Whether a merged pull request still needs its merged comment: its hand-off comment is there and no merged
     * comment yet. The comments are the only record, so a restart posts nothing twice.
     * @returns {boolean}
     */
    awaitsMergedComment: () => factory.some((c) => starts(c.body, ON_PULL)) && !factory.some((c) => starts(c.body, MERGED_BY_AUTO_MERGE)),
  };
}
