<!-- prototype: liveWideH, liveConnectingH (Running and Waits for you; at 3200 px the last 30 days under Running, the inbox beside).
     The queue shows in the rail beside the page, as in the prototype, so it is not repeated here. -->
<script setup lang="ts">
import { pathOf, stats as readStats } from '../api';
import InboxCard from '../components/inbox/InboxCard.vue';
import InboxEmpty from '../components/inbox/InboxEmpty.vue';
import InboxError from '../components/inbox/InboxError.vue';
import InboxSkeleton from '../components/inbox/InboxSkeleton.vue';
import LiveConnecting from '../components/live/LiveConnecting.vue';
import LiveEmpty from '../components/live/LiveEmpty.vue';
import RunCard from '../components/live/RunCard.vue';
import CostChart from '../components/stats/CostChart.vue';
import PrChart from '../components/stats/PrChart.vue';
import StatsTiles from '../components/stats/StatsTiles.vue';
import { useCached } from '../composables/useCached';
import { useMedia } from '../composables/useMedia';
import { useRepoLink } from '../composables/useRepoLink';
import { useShownInbox } from '../composables/useShownInbox';
import { runKey, useCockpitStore } from '../stores/cockpit';
import { itemKey, useInboxStore } from '../stores/inbox';
import { useReposStore } from '../stores/repos';
import { useSettingsStore } from '../stores/settings';
import type { Stats } from '../types';

const store = useCockpitStore();
const inbox = useInboxStore();
const repos = useReposStore();
const link = useRepoLink();
// What the repo filter keeps.
const shown = useShownInbox();
const runs = shown.running;
// The idle limit under each card's "Since last step" comes from the settings.
const settings = useSettingsStore();
if (!settings.settings) void settings.load();

// Only a 4K screen has room for the last 30 days. They are read once it is that wide, then again every 5 minutes (the
// server caches them that long), as the screen stays open for days. Until a read works they are left out; a later
// failed read keeps the last ones. They are kept with the Stats page's 30 days, so each shows the other's at once.
const REREAD_MS = 5 * 60_000;
const big = useMedia('(min-width: 3200px)');
// With the repo filter set they are that target's; a target the factory does not serve has none.
const only = () => repos.only ?? undefined;
const key = () => (big.value && !repos.pending && !repos.notServed ? pathOf('GET /api/stats', { days: 30, target: only() }) : null);
const stats = useCached<Stats>(key, (fresh) => readStats(30, fresh, only()), { every: REREAD_MS }).data;
</script>

<template>
  <LiveConnecting
    v-if="!store.state"
    :since="store.frozenAt"
  />
  <div
    v-else
    class="cols"
  >
    <div class="col">
      <section aria-label="Running">
        <div class="sec-h">
          <h2>Running</h2>
          <span class="faint mono n">{{ runs.length }} running</span>
        </div>
        <div
          v-if="runs.length"
          class="runs"
        >
          <RunCard
            v-for="run in runs"
            :key="runKey(run)"
            :run="run"
          />
        </div>
        <LiveEmpty v-else />
      </section>
      <section
        v-if="big && stats"
        aria-label="Last 30 days"
      >
        <div class="sec-h">
          <h2>Last 30 days</h2>
          <RouterLink
            :to="link('/stats')"
            class="faint all"
          >
            all stats
          </RouterLink>
        </div>
        <StatsTiles :stats="stats" />
        <div class="grid6">
          <PrChart
            class="s3"
            :stats="stats"
          />
          <CostChart
            class="s3"
            :stats="stats"
          />
        </div>
      </section>
    </div>
    <div class="side">
      <section
        class="waits"
        aria-label="Waits for you"
      >
        <div class="sec-h">
          <h2>Waits for you</h2>
          <span
            v-if="inbox.inbox"
            class="badge"
          >{{ shown.count.value }}</span>
        </div>
        <InboxSkeleton
          v-if="inbox.loading"
          :cards="1"
        />
        <InboxError
          v-else-if="inbox.unread"
          :error="inbox.error ?? ''"
        />
        <div
          v-else-if="shown.count.value"
          class="icols"
        >
          <InboxCard
            v-for="entry in shown.items.value"
            :key="`${entry.kind}-${itemKey(entry.item)}`"
            :entry="entry"
            compact
          />
        </div>
        <InboxEmpty v-else />
      </section>
    </div>
  </div>
</template>

<style scoped>
.col{display:grid;gap:1.5rem;min-width:0}
.sec-h{display:flex;align-items:baseline;gap:.75rem;margin-bottom:.6rem}
.sec-h h2{margin:0;font-size:var(--t-lg);font-weight:600}
.n{font-size:var(--t-sm)}
.all{font-size:var(--t-sm)}
/* A card keeps its share of the width however many run: a half, and a third from 2400 px. */
.runs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1.25rem}
@media (min-width:2400px){.runs{grid-template-columns:repeat(3,minmax(0,1fr))}}
.cols{display:grid;gap:1.5rem;align-items:start}
.cols>*{min-width:0}
.badge{min-width:1.25rem;height:1.25rem;padding:0 .35rem;border-radius:999px;background:var(--wait);color:var(--on-wait);font-size:var(--t-xs);font-weight:700;display:inline-grid;place-items:center}
.icols{display:grid;grid-template-columns:repeat(auto-fill,minmax(24rem,1fr));gap:1rem;align-items:start}
/* On a 4K screen the inbox is a column beside the runs and the last 30 days (prototype: big). */
@media (min-width:3200px){.cols{grid-template-columns:minmax(0,1fr) 28rem}.icols{grid-template-columns:1fr}}
.side{display:grid;gap:1.5rem;min-width:0}
.grid6{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:1rem;margin-top:1rem}
.s3{grid-column:span 3}
</style>
