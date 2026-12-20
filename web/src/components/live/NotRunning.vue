<!-- not in the prototype: /run/<target>/<n> for an issue whose run is not running -->
<script setup lang="ts">
import AppIcon from '../base/AppIcon.vue';
import BaseCard from '../base/BaseCard.vue';
import { useRepoLink } from '../../composables/useRepoLink';

// `target`: the issue's target, when the URL names it.
defineProps<{ issue: number; target?: string }>();
const link = useRepoLink();
</script>

<template>
  <BaseCard class="empty">
    <div class="em-i">
      <AppIcon name="tag" />
    </div>
    <b>#{{ issue }} is not running.</b>
    <RouterLink :to="link(target === undefined ? `/history/${issue}` : `/history/${encodeURIComponent(target)}/${issue}`)">
      See its history
    </RouterLink>
    <slot />
  </BaseCard>
</template>

<style scoped>
.empty{padding:2.5rem 1.5rem;display:flex;flex-direction:column;align-items:center;gap:.6rem;text-align:center}
.em-i{width:3rem;height:3rem;border-radius:50%;display:grid;place-items:center;border:1px dashed var(--line-2);color:var(--text-3);font-size:1.3rem}
.empty a{color:var(--run)}
</style>
