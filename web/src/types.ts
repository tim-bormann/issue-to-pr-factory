// The shapes the factory sends, from its own typedefs: a field the server changes fails the type check here.
import type {
  Queued as TargetQueued, Ready as TargetReady, Setup as TargetSetup, Stopped as TargetStopped, Tagged,
} from '../../lib/cockpit-types.mjs';

export type {
  Access, Activity, CockpitApi, CockpitState, Failed, HistoryIssue, HistoryItem, Inbox, Refusal, Run, RunStep, Settings, Stats, Tagged, TargetInfo,
} from '../../lib/cockpit-types.mjs';

/** A stopped item of the inbox, with its target and repo. */
export type Stopped = Tagged<TargetStopped>;
/** An issue ready to approve, with its target and repo. */
export type Ready = Tagged<TargetReady>;
/** A stop before setup, with its target and repo. */
export type Setup = Tagged<TargetSetup>;
/** An item the factory takes next, with its target and repo. */
export type Queued = Tagged<TargetQueued>;
