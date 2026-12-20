<!-- prototype: statsH, statsSkelH -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { pathOf, stats as readStats } from '../api';
import BaseCard from '../components/base/BaseCard.vue';
import RefreshStatus from '../components/base/RefreshStatus.vue';
import CostChart from '../components/stats/CostChart.vue';
import PrChart from '../components/stats/PrChart.vue';
import StatsSkeleton from '../components/stats/StatsSkeleton.vue';
import StatsTiles from '../components/stats/StatsTiles.vue';
import { useCached } from '../composables/useCached';
import { percentOfMost, weekRows } from '../model/stats';
import { useReposStore } from '../stores/repos';
import type { Stats } from '../types';

type Days = 7 | 30 | 90;
const PERIODS: Days[] = [7, 30, 90];

const days = ref<Days>(30);
const repos = useReposStore();
// With the repo filter set, the numbers are that target's; one the factory does not serve has none, so none are asked,
// nor before the state says which are served.
const only = () => repos.only ?? undefined;
// Each period and target is kept apart, so an answer for another never shows under the one chosen.
const read = useCached<Stats>(() => (repos.pending || repos.notServed ? null : pathOf('GET /api/stats', { days: days.value, target: only() })),
  (fresh) => readStats(days.value, fresh, only()));
const stats = read.data;
/** Only for a period with no numbers, and not while it is read again: then the skeleton shows. */
const error = computed(() => (stats.value || read.loading.value || !read.error.value ? '' : `Could not load the stats: ${read.error.value}`));

const rework = computed(() => {
  const r = stats.value?.rework;
  if (!r) return null;
  const once = r.issues - r.reworked;
  return { once, more: r.reworked, percent: r.issues ? Math.round((r.reworked / r.issues) * 100) : 0 };
});

const stops = computed(() => {
  const list = stats.value?.stopsByCause;
  if (!list) return null;
  const widths = percentOfMost(list.map((s) => s.count));
  return {
    rows: list.map((s, i) => ({ ...s, width: widths[i] })),
    label: `Why runs stop: ${list.map((s) => `${s.label} ${s.count}`).join(', ') || 'none'}`,
  };
});

const weeks = computed(() => {
  const list = stats.value?.timeByWeek;
  if (!list) return null;
  // Each bar on the same scale: a full bar is the whole week.
  const rows = weekRows(list);
  return {
    rows,
    label: `Time per week with a run going and with something waiting for you: ${rows.map((r) => `${r.week} ${r.text}`).join(', ')}`,
  };
});
</script>

<template>
  <div class="head">
    <h1 class="h1">
      Stats
    </h1>
    <span class="grow" />
    <RefreshStatus
      v-if="read.at.value !== null"
      :at="read.at.value"
      :reading="read.loading.value"
      :error="read.error.value"
      @reload="read.reload"
    />
    <div
      class="range"
      role="group"
      aria-label="Period"
    >
      <button
        v-for="p in PERIODS"
        :key="p"
        type="button"
        :aria-pressed="days === p"
        :title="`Show the last ${p} days`"
        @click="days = p"
      >
        {{ p }} days
      </button>
    </div>
  </div>
  <p
    v-if="repos.notServed"
    class="dim"
    data-not-served
  >
    The factory does not serve {{ repos.only }} now, so it has no stats.
  </p>
  <p
    v-else-if="error"
    role="alert"
    class="err"
  >
    {{ error }}
  </p>
  <StatsSkeleton
    v-if="!stats && !error && !repos.notServed"
    :days="days"
  />
  <div
    v-if="stats"
    class="body"
  >
    <StatsTiles :stats="stats" />
    <div class="grid6">
      <PrChart
        class="s4"
        :stats="stats"
      />
      <BaseCard
        v-if="rework"
        class="ch s2 rw"
        aria-label="Rework"
      >
        <h2>Rework</h2>
        <div>
          <span class="mono pc">{{ rework.percent }}%</span>
          <span class="dim note">of issues needed more than one round</span>
        </div>
        <div
          class="stack"
          role="img"
          :aria-label="`${rework.once} issues one round, ${rework.more} more than one`"
        >
          <span
            class="once"
            :style="{ flex: rework.once }"
          />
          <span
            class="more"
            :style="{ flex: rework.more }"
          />
        </div>
        <div class="lgd col">
          <span><i class="sw once" />1 round <b class="mono">{{ rework.once }}</b></span>
          <span><i class="sw more" />more than one <b class="mono">{{ rework.more }}</b></span>
        </div>
      </BaseCard>
      <BaseCard
        v-if="stops"
        class="ch s2"
        aria-label="Why runs stop"
      >
        <h2>Why runs stop <span class="faint mono n">{{ stats.totals.stops }}</span></h2>
        <div
          class="hbs"
          role="img"
          :aria-label="stops.label"
        >
          <div
            v-for="s in stops.rows"
            :key="s.label"
            class="hb"
          >
            <span class="dim ell">{{ s.label }}</span>
            <div>
              <div
                class="hb-t"
                :style="{ width: `${s.width}%` }"
              />
            </div>
            <span class="mono c">{{ s.count }}</span>
          </div>
        </div>
      </BaseCard>
      <BaseCard
        v-if="weeks"
        class="ch s2"
        aria-label="Time per week"
      >
        <h2>Time per week</h2>
        <div class="lgd">
          <span><i class="sw m" />machine</span>
          <span><i class="sw w" />waiting for you</span>
        </div>
        <div
          class="wks"
          role="img"
          :aria-label="weeks.label"
        >
          <div
            v-for="w in weeks.rows"
            :key="w.week"
            class="wk"
            :title="w.text"
          >
            <span class="faint mono xs">{{ w.week }}</span>
            <div class="trk">
              <span
                class="m"
                :class="{ on: w.machineWidth > 0 }"
                :style="{ width: `${w.machineWidth}%` }"
              />
              <span
                class="w"
                :class="{ on: w.waitingWidth > 0 }"
                :style="{ width: `${w.waitingWidth}%` }"
              />
            </div>
            <span class="mono xs c">{{ w.short }}</span>
          </div>
        </div>
        <div class="faint xs foot">
          all issues · a full bar is one week
        </div>
      </BaseCard>
      <CostChart
        class="s2"
        :stats="stats"
      />
    </div>
  </div>
</template>

<style scoped>
.head{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
.h1{margin:0;font-size:var(--t-xl);font-weight:600;letter-spacing:-.01em;line-height:1.2}
.grow{flex:1}
.range{display:inline-flex;border:1px solid var(--line-2);border-radius:var(--r-md);padding:2px;gap:2px}
.range button{font-size:var(--t-sm);padding:.25rem .7rem;border:0;border-radius:.3rem;background:transparent;color:var(--text-2);cursor:pointer}
.range button[aria-pressed=true]{background:var(--surface-3);color:var(--text)}
.err{margin:0;color:var(--fail);font-size:var(--t-sm)}
/* As the page column around it, so the tiles and charts sit as before. */
.body{display:flex;flex-direction:column;gap:1rem;min-width:0}
.grid6{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:1rem}
.s4{grid-column:span 4}
.s2{grid-column:span 2}
.ch{padding:.9rem 1.1rem 1rem;display:flex;flex-direction:column;gap:.7rem;min-width:0}
.ch h2{margin:0;font-size:var(--t-sm);font-weight:600}
.n{font-weight:400}
.pc{font-size:var(--t-2xl);font-weight:500}
.note{font-size:var(--t-sm);margin-left:.4rem}
.xs{font-size:var(--t-xs)}
.c{text-align:right}
.ell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lgd{display:flex;gap:.9rem;font-size:var(--t-xs);color:var(--text-2);flex-wrap:wrap}
.lgd span{display:inline-flex;align-items:center;gap:.35rem}
.lgd.col{flex-direction:column;gap:.3rem}
.lgd b{margin-left:auto}
.sw{width:.65rem;height:.65rem;border-radius:.15rem;display:inline-block}
.stack{display:flex;height:1.5rem;border-radius:.3rem;overflow:hidden;gap:2px}
.once{background:var(--done)}
.more{background:var(--wait)}
.hbs{display:flex;flex-direction:column;gap:.45rem}
.hb{display:grid;grid-template-columns:10rem minmax(0,1fr) 1.5rem;gap:.6rem;align-items:center;font-size:var(--t-sm)}
.hb-t{height:.8rem;border-radius:.2rem;background:var(--wait)}
.wks{display:flex;flex-direction:column;gap:.6rem}
.wk{display:grid;grid-template-columns:3rem minmax(0,1fr) auto;gap:.6rem;align-items:center;font-size:var(--t-sm)}
/* One bar per week: machine time solid, the waiting time drawn over it hatched with a dashed edge. */
.trk{position:relative;height:1.1rem;border-radius:.25rem;background:var(--surface-3);overflow:hidden}
.trk>span{position:absolute;left:0;top:0;bottom:0;box-sizing:border-box;border-radius:.25rem}
/* A few hours of a 168h week is a sliver: keep it in sight. */
.trk>.on{min-width:.3rem}
.m{background:var(--run)}
.w{background:repeating-linear-gradient(135deg,var(--hatch) 0 4px,transparent 4px 8px)}
.w.on,.sw.w{border:1px dashed var(--wait)}
.sw.w{background:repeating-linear-gradient(135deg,var(--hatch) 0 3px,transparent 3px 6px)}
@media (max-width:1100px){.grid6>*{grid-column:span 6}}
</style>
