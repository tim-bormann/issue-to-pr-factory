<!-- prototype: filterNoteH -->
<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router';
import { useReposStore } from '../../stores/repos';

const repos = useReposStore();
const route = useRoute();
const router = useRouter();

const showAll = () => router.push({ path: route.path, query: { ...route.query, repo: undefined } });
</script>

<template>
  <div
    v-if="repos.only !== null"
    class="dim note"
    data-filter-note
  >
    Showing <span class="mono name">{{ repos.only }}</span> only ·<button
      class="linkbtn"
      type="button"
      @click="showAll"
    >
      Show all repos
    </button>
  </div>
</template>

<style scoped>
.note{font-size:var(--t-sm)}
.name{color:var(--text)}
.linkbtn{background:none;border:0;padding:0;font:inherit;font-size:var(--t-xs);font-weight:600;margin-left:.3em;color:var(--run);cursor:pointer;text-decoration:underline}
</style>
