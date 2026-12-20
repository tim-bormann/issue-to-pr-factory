// What the cockpit's retry, approve and backlog buttons do on GitHub: the same label and comment steps the owner takes by hand. Pure: no I/O.
import { stopOf } from './stops.mjs';
import { isDraftStop, stoppedStage } from './thread.mjs';
import { readiness, BACKLOG } from './ready.mjs';

/** @import { Config } from './settings.mjs' */

/** @typedef {{ comment?: string, add?: string[], remove?: string[] }} Step */

/** The stages the owner can approve an issue for. */
export const APPROVE_STAGES = ['implement', 'explore'];

/**
 * The GitHub steps one cockpit action takes, in order, or why it does nothing.
 * @param {{ kind: 'retry', number: number, answer?: string } | { kind: 'approve', number: number, stage: string, open: number[] }
 *   | { kind: 'backlog', number: number, backlog: boolean, open: number[] }} action
 *   `open` is every open issue number, for readiness; `backlog` true puts a ready issue in the backlog, false takes it out
 * @param {any} item for a retry, the item as `gh.listCandidates` gives it; for an approve or backlog, the issue as
 *   `gh.listOpenIssues` gives it; undefined when GitHub no longer lists it
 * @param {Config} cfg
 * @returns {Step[] | { refuse: string }}
 */
export function plan(action, item, cfg) {
  const n = action.number;
  if (action.kind === 'retry') {
    if (!item?.labels.includes(cfg.states.needsHuman)) return { refuse: `#${n} is not waiting for you` };
    /** @type {Step[]} */
    const steps = [];
    if (action.answer?.trim()) steps.push({ comment: action.answer });
    // An implement draft took the trigger off the issue; its stop says to add it back before removing needs-human.
    const { stop } = stopOf(item.comments, cfg);
    if (stop !== null && isDraftStop(stop) && stoppedStage(stop) === 'implement') steps.push({ add: [cfg.triggers.implement] });
    steps.push({ remove: [cfg.states.needsHuman] });
    return steps;
  }
  if (action.kind === 'backlog') {
    if (!item) return { refuse: `#${n} is not open` };
    if (!action.backlog) return item.labels.includes(BACKLOG) ? [{ remove: [BACKLOG] }] : { refuse: `#${n} is not in the backlog` };
    const held = readiness(item, /** @type {Config & { repo: string }} */ (cfg), action.open);
    return held ? { refuse: `#${n} ${held}` } : [{ add: [BACKLOG] }];
  }
  if (!APPROVE_STAGES.includes(action.stage)) return { refuse: `${action.stage} is not a stage you can approve` };
  if (!item) return { refuse: `#${n} is not open` };
  const held = readiness(item, /** @type {Config & { repo: string }} */ (cfg), action.open);
  if (held) return { refuse: `#${n} ${held}` };
  return [{ add: [cfg.triggers[action.stage]] }];
}
