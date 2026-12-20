<!-- prototype: costChartH -->
<script setup lang="ts">
import { computed } from 'vue';
import BaseCard from '../base/BaseCard.vue';
import { money } from '../../model/format';
import { percentOfMost } from '../../model/stats';
import type { Stats } from '../../types';

const props = defineProps<{ stats: Stats }>();

const most = computed(() => Math.max(0, ...props.stats.costByDay.map((d) => d.costUsd)));
const heights = computed(() => percentOfMost(props.stats.costByDay.map((d) => d.costUsd)));
</script>

<template>
  <BaseCard
    class="ch"
    aria-label="Cost per day"
  >
    <div class="head">
      <h2>Cost per day</h2>
      <span class="grow" />
      <span
        class="mono tot"
        title="What the runs cost in this period: an estimate at API list price, not your bill"
      >{{ money(stats.totals.costUsd) }}</span>
      <span class="faint n">{{ stats.days }} days</span>
    </div>
    <div
      class="bars"
      role="img"
      :aria-label="`Cost per day over ${stats.days} days, up to ${money(most)} a day`"
    >
      <div
        v-for="(d, i) in stats.costByDay"
        :key="d.day"
        class="bar"
        :title="`${d.day}: ${money(d.costUsd)}`"
      >
        <span :style="{ height: `${heights[i]}%` }" />
      </div>
    </div>
    <div class="xax">
      <span>{{ stats.days }} days ago</span><span>max {{ money(most) }}</span><span>today</span>
    </div>
  </BaseCard>
</template>

<style scoped>
.ch{padding:.9rem 1.1rem 1rem;display:flex;flex-direction:column;gap:.7rem;min-width:0}
.ch h2{margin:0;font-size:var(--t-sm);font-weight:600}
.head{display:flex;align-items:baseline;gap:.6rem}
.grow{flex:1}
.tot{font-weight:600}
.n{font-size:var(--t-xs)}
.bars{display:flex;align-items:flex-end;gap:2px;height:7rem;border-bottom:1px solid var(--line-2)}
.bar{flex:1;display:flex;flex-direction:column-reverse;gap:1px;height:100%;min-width:0}
.bar span{display:block;border-radius:1px;background:var(--run);opacity:.8}
.xax{display:flex;justify-content:space-between;font-size:var(--t-xs);color:var(--text-3);font-family:var(--f-mono)}
</style>
