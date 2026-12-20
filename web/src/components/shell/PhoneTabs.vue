<!-- prototype: tabsH -->
<script setup lang="ts">
import AppIcon from '../base/AppIcon.vue';
import { computed } from 'vue';
import { useNav } from '../../composables/useNav';
import { useRepoLink } from '../../composables/useRepoLink';

withDefaults(defineProps<{ waiting?: number }>(), { waiting: 0 });
const nav = useNav();
// Repos has no tab: the repo filter's sheet leads there.
const links = computed(() => nav.value.filter((l) => !l.railOnly));
const repoLink = useRepoLink();
</script>

<template>
  <nav
    class="tabs"
    aria-label="Pages"
  >
    <RouterLink
      v-for="link in links"
      :key="link.to"
      :to="repoLink(link.to)"
      :aria-current="link.current ? 'page' : undefined"
      :title="link.hint"
    >
      <AppIcon :name="link.icon" />{{ link.label }}<span
        v-if="link.to === '/inbox' && waiting"
        class="tb"
      >{{ waiting }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
/* One column per link: five once every screen is in, as in the prototype. */
.tabs{flex:none;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;border-top:1px solid var(--line);background:var(--bg-2);padding:.3rem .25rem calc(.4rem + env(safe-area-inset-bottom))}
.tabs a{display:flex;flex-direction:column;align-items:center;gap:.2rem;min-height:2.95rem;justify-content:center;font-size:.6875rem;color:var(--text-3);text-decoration:none;font-weight:500;position:relative}
.tabs a .ico{font-size:1.3rem}.tabs a[aria-current=page]{color:var(--run)}
.tb{position:absolute;top:.1rem;left:calc(50% + .35rem);min-width:1.1rem;height:1.1rem;border-radius:999px;background:var(--wait);color:var(--on-wait);font-size:.6875rem;font-weight:700;display:grid;place-items:center;padding:0 .25rem}
</style>
