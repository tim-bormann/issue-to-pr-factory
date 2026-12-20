// A run for the Live tests, with every field set; pass the fields a test cares about.
import type { Run } from '../../types';

export const NOW = 1_000_000_000;

/**
 * A running implement run of score-pad with no steps, started ten minutes before `NOW`.
 * @param over the fields to change
 * @returns the run
 */
export function makeRun(over: Partial<Run> = {}): Run {
  return {
    issue: 7, target: 'score-pad', stage: 'implement', title: 'A run', status: 'running', startedAt: NOW - 600_000, session: null, step: null,
    lastStepAt: null, endedAt: null, end: null, costUsd: 0, tokensIn: 0, cachedIn: 0, tokensOut: 0, denials: 0, sessions: 0,
    steps: [], activity: [], ...over,
  };
}
