// The list behind "N denied": a run's refused tool calls, the same call in one row.
import type { HistoryIssue, Refusal } from '../types';

/** The same call (tool and input), with how often it was refused, in which sessions and why. */
export type RefusalRow = { tool: string; input: string; count: number; sessions: string[]; reasons: string[] };

/**
 * The refusals as rows, one for each tool and input, in the order first refused.
 * @param refusals a run's refusals
 * @returns the rows; `reasons` is empty when the log gives none
 */
export function refusalRows(refusals: Refusal[]): RefusalRow[] {
  const rows = new Map<string, RefusalRow>();
  for (const { stage, session, tool, input, reason } of refusals) {
    const key = JSON.stringify([tool, input]);
    const row = rows.get(key) ?? { tool, input, count: 0, sessions: [], reasons: [] };
    rows.set(key, row);
    row.count += 1;
    const where = stage && stage !== session ? `${stage} · ${session} session` : `${session} session`;
    if (!row.sessions.includes(where)) row.sessions.push(where);
    if (reason !== null && !row.reasons.includes(reason)) row.reasons.push(reason);
  }
  return [...rows.values()];
}

/**
 * The refusals of a finished run, from its sessions.
 * @param run a run of the issue's history
 * @returns the refusals, in the order of the sessions
 */
export function refusalsOfRun(run: Pick<HistoryIssue['runs'][number], 'stage' | 'sessions'>): Refusal[] {
  return run.sessions.flatMap((s) => (s.refusals ?? []).map((r) => ({ stage: run.stage, session: s.name, ...r })));
}
