<!-- not in the prototype: /run/<issue> and /history/<issue>, the URLs from before they named the target.
     They open the run when only one target has that issue, else they go to Live or History. -->
<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { history, pathOf } from '../api';
import HistoryRunSkeleton from '../components/history/HistoryRunSkeleton.vue';
import { useCached } from '../composables/useCached';
import { useRepoLink } from '../composables/useRepoLink';
import { useCockpitStore } from '../stores/cockpit';
import { useReposStore } from '../stores/repos';
import type { CockpitApi } from '../types';
import RunView from './RunView.vue';

const route = useRoute();
const router = useRouter();
const link = useRepoLink();
const cockpit = useCockpitStore();
const repos = useReposStore();

const page = computed(() => (route.name === 'old-run' ? 'run' : route.name === 'old-history' ? 'history' : null));
const issue = computed(() => Number(route.params.issue));
// With one target served the run is its: nothing to look up. A past run is looked up in the history list.
const single = computed(() => (repos.served.length === 1 ? repos.served[0] : null));
const list = useCached<CockpitApi['GET /api/history']['answer']>(
  () => (page.value === 'history' && cockpit.state && !single.value ? pathOf('GET /api/history', {}) : null), history);

/** The target to open, `null` when none or several have the issue, undefined while that is not known. */
const target = computed<string | null | undefined>(() => {
  if (!cockpit.state) return undefined;
  if (single.value) return single.value;
  const runs = cockpit.state.runs.filter((r) => r.issue === issue.value);
  const names = new Set(runs.flatMap((r) => r.target ?? []));
  if (page.value === 'run') {
    // A state that names no targets has none to open: the page shows its run here.
    if (!cockpit.state.targets) return undefined;
  } else {
    if (list.error.value === null && !list.data.value) return undefined;
    for (const r of list.data.value?.runs ?? []) if (r.issue === issue.value) names.add(r.target);
  }
  return names.size === 1 ? [...names][0] : null;
});

watch([page, issue, target], () => {
  if (page.value === null || target.value === undefined) return;
  void router.replace(target.value === null
    ? link(page.value === 'run' ? '/live' : '/history')
    : { path: `/${page.value}/${encodeURIComponent(target.value)}/${issue.value}`, query: route.query });
}, { immediate: true });
</script>

<template>
  <HistoryRunSkeleton v-if="page === 'history'" />
  <RunView v-else />
</template>
