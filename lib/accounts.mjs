// Who is who on GitHub: the owner (the person), the approvers the factory trusts, and the bot it posts as. Pure: no I/O.
import { same } from './text.mjs';

/**
 * The accounts a factory knows: a login stands for one account that is owner, approver and bot at once.
 * @typedef {string | { owner: string, bot?: string | null, approvers?: string[] | null }} Who
 */

/**
 * The factory's machine account: what it posts, labels and pushes as.
 * @param {Who} who
 * @returns {string} the owner when no bot is set
 */
export const botOf = (who) => (typeof who === 'string' ? who : who.bot ?? who.owner);

/**
 * The logins whose labels, edits and comments count.
 * @param {Who} who
 * @returns {string[]} `[owner]` when no approvers are set
 */
export const approversOf = (who) => (typeof who === 'string' ? [who] : who.approvers ?? [who.owner]);

/**
 * Whether a login is the factory's bot, in any case.
 * @param {string} login
 * @param {Who} who
 * @returns {boolean}
 */
export const isBot = (login, who) => same(login, botOf(who));

/**
 * Whether a login is one of the approvers, in any case.
 * @param {string} login
 * @param {Who} who
 * @returns {boolean}
 */
export const isApprover = (login, who) => approversOf(who).some((a) => same(login, a));

/**
 * Whether the factory trusts a login: an approver, or its own bot (explore adds agent:implement itself).
 * @param {string} login
 * @param {Who} who
 * @returns {boolean}
 */
export const isTrusted = (login, who) => isApprover(login, who) || isBot(login, who);
