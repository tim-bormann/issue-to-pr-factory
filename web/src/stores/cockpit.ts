import { defineStore } from 'pinia';
import type { CockpitState, Run } from '../types';

/** When a run ended, for sorting and for its "ago" time: a run with no end counts from its start. */
export const endTime = (r: Run): number => r.endedAt ?? r.startedAt;

/** A run's key, as the factory keeps its runs: by target and issue, so #12 in two targets is two runs. */
export const runKey = (r: Pick<Run, 'issue' | 'target'>): string => `${r.target ?? ''}#${r.issue}`;

export type Connection = 'connecting' | 'live' | 'offline' | 'ended' | 'loggedOut';

/** The factory's live state, how the page is connected to it, and when it froze (`null` while live). */
export const useCockpitStore = defineStore('cockpit', {
  state: () => ({
    state: null as CockpitState | null,
    connection: 'connecting' as Connection,
    frozenAt: null as number | null,
  }),
  getters: {
    running: (s): Run[] => s.state?.runs.filter((r) => r.status === 'running') ?? [],
    /** The running runs by start, oldest first, as Live lists them. */
    runningOldestFirst(): Run[] {
      return [...this.running].sort((a, b) => a.startedAt - b.startedAt);
    },
    ended: (s): Run[] => s.state?.runs.filter((r) => r.status !== 'running') ?? [],
    /** The ended runs by when they ended (a run with no end by its start), newest first, as the rail lists them. */
    endedNewestFirst(): Run[] {
      return [...this.ended].sort((a, b) => endTime(b) - endTime(a));
    },
    /** The factory is stopping or has stopped. */
    halted: (s): boolean => s.state?.phase === 'stopping' || s.state?.phase === 'stopped',
  },
  actions: {
    /** Takes a new state from the stream: the page is live again. */
    receive(s: CockpitState) {
      this.state = s;
      this.connection = 'live';
      this.frozenAt = null;
    },
    /**
     * The stream is lost: keeps the last state and the time it first froze.
     * Once the factory stops or has stopped it does not come back, so the connection has ended.
     */
    lost() {
      this.connection = this.halted ? 'ended' : 'offline';
      this.frozenAt ??= Date.now();
    },
    /** The factory no longer knows this login (it restarted with a new token). */
    loggedOut() {
      this.connection = 'loggedOut';
    },
  },
});
