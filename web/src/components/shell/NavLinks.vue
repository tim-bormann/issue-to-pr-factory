<!-- prototype: the .nav part of railH -->
<script setup lang="ts">
import AppIcon from '../base/AppIcon.vue';
import { useNav } from '../../composables/useNav';
import { useRepoLink } from '../../composables/useRepoLink';

// `targets`: what the Repos link counts, such as "4 · 1 paused"; empty for nothing.
withDefaults(defineProps<{ waiting?: number; targets?: string }>(), { waiting: 0, targets: '' });
const links = useNav();
const link = useRepoLink();
</script>

<template>
  <div class="nav">
    <RouterLink
      v-for="l in links"
      :key="l.to"
      :to="link(l.to)"
      :aria-current="l.current ? 'page' : undefined"
      :title="l.hint"
    >
      <AppIcon :name="l.icon" />{{ l.label }}<span
        v-if="l.to === '/inbox' && waiting"
        class="badge"
        :aria-label="`${waiting} waiting`"
        :title="`${waiting} wait for you`"
      >{{ waiting }}</span><span
        v-if="l.to === '/repos' && targets"
        class="faint mono rc"
        title="The targets the factory knows, and how many are paused"
      >{{ targets }}</span>
    </RouterLink>
  </div>
</template>

<style scoped>
.nav{border-top:1px solid var(--line);padding:.5rem;display:flex;flex-direction:column;gap:2px;flex:none}
.nav a{display:flex;align-items:center;gap:.65rem;padding:.48rem .6rem;border-radius:var(--r-md);color:var(--text-2);text-decoration:none;font-size:var(--t-sm);font-weight:500}
.nav a:hover,.nav a[aria-current=page]{background:var(--surface-2);color:var(--text)}
.nav a .ico{font-size:1.05rem}
.rc{margin-left:auto;font-size:var(--t-xs)}
.badge{margin-left:auto;min-width:1.25rem;height:1.25rem;padding:0 .35rem;border-radius:999px;background:var(--wait);color:var(--on-wait);font-size:var(--t-xs);font-weight:700;display:inline-grid;place-items:center}
</style>
