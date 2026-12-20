<script setup lang="ts">
import { watch } from 'vue';
import { call, pathOf } from '../../api';
import { useCached } from '../../composables/useCached';
import type { Refusal, Run } from '../../types';
import RefusalList from '../base/RefusalList.vue';

// The live run's refused tool calls. The live state has only their count: they are read from the run's logs.
const props = defineProps<{ run: Run }>();
const params = () => ({ target: props.run.target ?? '', issue: props.run.issue });
const read = useCached<{ refusals: Refusal[] }>(
  () => pathOf('GET /api/runs/:target/:issue/refusals', params()),
  () => call('GET /api/runs/:target/:issue/refusals', params()),
);
// A new count means a session ended: the list is longer now, and must match the count.
watch(() => props.run.denials, () => void read.reload());
</script>

<template>
  <div
    v-if="read.loading.value"
    class="faint note"
  >
    Loading…
  </div>
  <div
    v-else-if="read.error.value"
    class="note"
    role="alert"
  >
    Could not load the list: {{ read.error.value }}
  </div>
  <RefusalList
    v-else-if="read.data.value"
    :refusals="read.data.value.refusals"
  />
</template>

<style scoped>
.note{font-size:var(--t-xs);font-weight:400}
</style>
