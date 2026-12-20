<!-- prototype: usageH, paintUsage -->
<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import AppIcon from '../base/AppIcon.vue';
import BaseCard from '../base/BaseCard.vue';
import { cachedPercent, money, tokens } from '../../model/format';
import type { Run } from '../../types';
import LiveRefusals from './LiveRefusals.vue';

const props = defineProps<{ run: Run }>();

const shown = computed(() => ({
  cost: money(props.run.costUsd),
  tin: tokens(props.run.tokensIn),
  tout: tokens(props.run.tokensOut),
  denied: String(props.run.denials),
}));
const cached = computed(() => cachedPercent(props.run));
const listed = ref(false);

// A number that changed flashes once. Its element is keyed by its text, so each change starts the flash again.
// Another run shown is not a change: nothing flashes.
type Key = keyof typeof shown.value;
const flash = reactive<Record<Key, boolean>>({ cost: false, tin: false, tout: false, denied: false });
watch(
  () => ({ issue: props.run.issue, values: shown.value }),
  (now, before) => {
    const same = now.issue === before.issue;
    for (const k of Object.keys(now.values) as Key[]) flash[k] = same && now.values[k] !== before.values[k];
  },
);
</script>

<template>
  <BaseCard
    class="usage"
    aria-label="Usage"
  >
    <div class="card-h">
      <h2 class="h2">
        Usage
      </h2>
      <span class="faint note">this run</span>
    </div>
    <div
      :key="shown.cost"
      :class="['u-cost', 'mono', flash.cost && 'flash']"
      data-u="cost"
      title="What the run has cost so far: an estimate at API list price, not your bill"
    >
      {{ shown.cost }}
    </div>
    <dl class="u-grid">
      <div title="Input tokens">
        <dt>tokens in</dt>
        <dd
          :key="shown.tin"
          :class="{ flash: flash.tin }"
          data-u="tin"
        >
          {{ shown.tin }}
        </dd>
      </div>
      <div title="Share of input tokens read from the cache">
        <dt>cached</dt>
        <dd>{{ cached }}%</dd>
        <div
          class="meter"
          aria-hidden="true"
        >
          <span :style="{ width: `${cached}%` }" />
        </div>
      </div>
      <div title="Output tokens">
        <dt>out</dt>
        <dd
          :key="shown.tout"
          :class="{ flash: flash.tout }"
          data-u="tout"
        >
          {{ shown.tout }}
        </dd>
      </div>
      <div title="Agent sessions started">
        <dt>sessions</dt>
        <dd>{{ run.sessions }}</dd>
      </div>
    </dl>
    <div
      v-if="run.denials > 0"
      class="denied warn"
      role="status"
    >
      <button
        type="button"
        :aria-expanded="listed"
        title="Show which tool calls were refused, and why"
        @click="listed = !listed"
      >
        <AppIcon
          name="warn"
          class="warn-i"
        />
        <span
          :key="shown.denied"
          :class="{ flash: flash.denied }"
          data-u="denied"
        >{{ run.denials }} denied<small>a tool the agent tried was refused</small></span>
        <AppIcon
          name="chevR"
          class="chev"
        />
      </button>
    </div>
    <div
      v-else
      class="denied ok"
    >
      0 denied
    </div>
    <div
      v-if="listed && run.denials > 0"
      class="listed"
    >
      <LiveRefusals :run="run" />
    </div>
  </BaseCard>
</template>

<style scoped>
.usage{width:19rem;flex:none;display:flex;flex-direction:column;overflow-y:auto}
.card-h{display:flex;align-items:center;gap:.6rem;padding:.7rem 1rem;border-bottom:1px solid var(--line);flex-wrap:wrap}
.h2{margin:0;font-size:var(--t-sm);font-weight:600}
.note{font-size:var(--t-xs)}
.u-cost{font-size:var(--t-2xl);font-weight:500;padding:.85rem 1rem .2rem;letter-spacing:-.02em}
.u-grid{display:grid;grid-template-columns:1fr 1fr;gap:.7rem 1rem;padding:.5rem 1rem .9rem;margin:0}
.u-grid dt{font-size:var(--t-xs);color:var(--text-3)}.u-grid dd{margin:0;font-family:var(--f-mono);font-size:var(--t-lg)}
.meter{width:100%;margin-top:.3rem;height:.3rem;border-radius:9px;background:var(--line-2);overflow:hidden;display:block}
.meter>span{display:block;height:100%;background:var(--done)}
.denied{margin:auto 1rem 1rem;padding:.6rem .75rem;border-radius:var(--r-md);display:flex;gap:.6rem;align-items:flex-start;font-size:var(--t-sm);font-weight:600}
.denied.warn{background:var(--wait-bg);color:var(--wait)}.denied.ok{background:var(--surface-2);color:var(--text-3);font-weight:500}
.denied small{display:block;font-weight:400;font-size:var(--t-xs);color:var(--text-2)}
.denied button{flex:1;display:flex;gap:.6rem;align-items:flex-start;padding:0;border:0;background:none;color:inherit;text-align:left;cursor:pointer}
.chev{margin:.2rem 0 0 auto}.denied button[aria-expanded=true] .chev{transform:rotate(90deg)}
.usage>*{flex-shrink:0}
.listed{padding:0 1rem 1rem}.listed :deep(.refusals){max-height:none}
.warn-i{font-size:1.1rem;margin-top:.1rem}
.flash{animation:flash .6s ease-out}
</style>
