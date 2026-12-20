<!-- prototype: tilesH -->
<script setup lang="ts">
import BaseCard from '../base/BaseCard.vue';
import { duration, money } from '../../model/format';
import type { Stats } from '../../types';

defineProps<{ stats: Stats }>();
</script>

<template>
  <div class="tiles">
    <BaseCard
      as="div"
      class="tile"
      title="Pull requests the factory opened in this period"
    >
      <div class="lbl">
        pull requests
      </div>
      <div class="v">
        {{ stats.totals.pullRequests }}
      </div>
    </BaseCard>
    <BaseCard
      as="div"
      class="tile"
      title="Of those, how many are merged"
    >
      <div class="lbl">
        merged
      </div>
      <div class="v done">
        {{ stats.totals.merged }}
      </div>
    </BaseCard>
    <BaseCard
      as="div"
      class="tile"
      title="Times a run stopped and waited for you"
    >
      <div class="lbl">
        stops
      </div>
      <div class="v wait">
        {{ stats.totals.stops }}
      </div>
    </BaseCard>
    <BaseCard
      as="div"
      class="tile"
      title="What the runs cost in this period: an estimate at API list price, not your bill"
    >
      <div class="lbl">
        cost
      </div>
      <div class="v">
        {{ money(stats.totals.costUsd) }}
      </div>
    </BaseCard>
    <BaseCard
      as="div"
      class="tile"
      title="From the start of a run to its pull request: half took longer, half less"
    >
      <div class="lbl">
        median time to PR
      </div>
      <div class="v">
        {{ stats.totals.medianToPrMs === null ? '—' : duration(stats.totals.medianToPrMs / 1000) }}
      </div>
    </BaseCard>
  </div>
</template>

<style scoped>
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:1rem}
.tile{padding:.85rem 1rem}
.tile .v{font-family:var(--f-mono);font-size:var(--t-2xl);font-weight:500;line-height:1.05;margin-top:.3rem;letter-spacing:-.02em;white-space:nowrap}
@media (max-width:600px){.tile .v{font-size:var(--t-xl)}}
.done{color:var(--done)}
.wait{color:var(--wait)}
</style>
