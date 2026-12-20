<!-- prototype: repoH -->
<!-- An item's target beside its issue number; nothing while the factory serves only one. -->
<script setup lang="ts">
import { useReposStore } from '../../stores/repos';

defineProps<{ target?: string | null | undefined }>();
const repos = useReposStore();
</script>

<template>
  <span
    v-if="repos.several && target"
    class="repo"
    title="The target this belongs to"
  >{{ target }}</span>
</template>

<style scoped>
.repo{font-family:var(--f-mono);font-size:var(--t-xs);font-weight:500;padding:.05rem .4rem;border-radius:var(--r-sm);border:1px solid var(--line-2);color:var(--text-2);white-space:nowrap;line-height:1.5}
</style>
