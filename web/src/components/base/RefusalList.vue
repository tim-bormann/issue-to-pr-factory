<script setup lang="ts">
import { computed } from 'vue';
import { refusalRows } from '../../model/refusals';
import type { Refusal } from '../../types';

// A run's refused tool calls: what was refused, how often, in which session and why.
const props = defineProps<{ refusals: Refusal[] }>();
const rows = computed(() => refusalRows(props.refusals));
</script>

<template>
  <ul
    class="refusals"
    aria-label="Refused tool calls"
    data-refusals
  >
    <li
      v-for="r in rows"
      :key="`${r.tool} ${r.input}`"
    >
      <div>
        <b>{{ r.tool }}</b> <span
          v-if="r.count > 1"
          class="n"
          :title="`Refused ${r.count} times`"
        >×{{ r.count }}</span> <span class="faint">{{ r.sessions.join(', ') }}</span>
      </div>
      <div class="mono input">
        {{ r.input || 'the log does not say with what input' }}
      </div>
      <div class="dim">
        {{ r.reasons.join(' ') || 'the log gives no reason' }}
      </div>
    </li>
  </ul>
</template>

<style scoped>
.refusals{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:.7rem;font-size:var(--t-xs);font-weight:400;max-height:20rem;overflow-y:auto}
.refusals div{overflow-wrap:anywhere}
.n{color:var(--wait);font-weight:600}
.input{margin:.15rem 0;color:var(--text)}
</style>
