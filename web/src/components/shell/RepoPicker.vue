<!-- prototype: rpickH -->
<!-- The repo filter: it stands where the status bar, or the phone's top line, names the repo. -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '../base/AppIcon.vue';
import BaseCard from '../base/BaseCard.vue';
import { useLayout } from '../../composables/useLayout';
import { useRepoCounts } from '../../composables/useRepoCounts';
import { useRepoLink } from '../../composables/useRepoLink';
import { useReposStore } from '../../stores/repos';

const repos = useReposStore();
const route = useRoute();
const router = useRouter();
const layout = useLayout();
const link = useRepoLink();
const counts = useRepoCounts();

const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const open = ref(false);

const busy = (target?: string) => {
  const c = counts(target);
  return `${c.running} running · ${c.waiting ?? '—'} waiting`;
};
// Before the targets are read, the state already names the served ones.
const options = computed(() => [
  { target: null, label: 'All repos', note: busy(), halted: false },
  ...(repos.list ?? repos.served.map((target) => ({ target, state: 'running' as const }))).map((t) => ({
    target: t.target, label: t.target, note: t.state === 'running' ? busy(t.target) : t.state, halted: t.state === 'halted',
  })),
]);

function choose(target: string | null) {
  open.value = false;
  button.value?.focus();
  void router.push({ path: route.path, query: { ...route.query, repo: target ?? undefined } });
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !open.value) return;
  open.value = false;
  button.value?.focus();
}
function onClick(e: MouseEvent) {
  if (!root.value?.contains(e.target as Node)) open.value = false;
}
onMounted(() => {
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', onClick);
});
onUnmounted(() => {
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('click', onClick);
});
</script>

<template>
  <span ref="root">
    <button
      ref="button"
      :class="['rpick', { set: repos.only !== null }]"
      type="button"
      title="Show every repo, or only one"
      aria-haspopup="listbox"
      :aria-expanded="open"
      @click="open = !open"
    ><AppIcon
      name="factory"
      class="fac"
    />{{ repos.only ?? 'All repos' }} ▾</button>
    <template v-if="open">
      <div
        v-if="layout === 'phone'"
        class="scrim"
        @click="open = false"
      />
      <BaseCard
        as="div"
        class="rpop"
        role="listbox"
        aria-label="Show repo"
      >
        <button
          v-for="o in options"
          :key="o.target ?? ''"
          type="button"
          :class="['opt', { on: o.target === repos.only }]"
          role="option"
          :aria-selected="o.target === repos.only"
          @click="choose(o.target)"
        >
          <span class="mono">{{ o.label }}</span><span :class="['n', { halted: o.halted }]">{{ o.note }}</span>
        </button>
        <RouterLink
          class="opt page"
          :to="link('/repos')"
          @click="open = false"
        >
          Repos page →
        </RouterLink>
      </BaseCard>
    </template>
  </span>
</template>

<style scoped>
.rpick{display:inline-flex;align-items:center;gap:.5rem;font:600 var(--t-sm)/1 var(--f-mono);color:var(--text);background:transparent;border:1px solid var(--line-2);border-radius:var(--r-md);padding:.3rem .55rem;cursor:pointer}
.fac{color:var(--run)}
.rpick.set{background:var(--run-bg);border-color:color-mix(in srgb,var(--run) 45%,transparent);color:var(--run)}
.sb.halted .rpick{color:var(--on-fail);border-color:rgb(255 255 255/.5);background:transparent}
.sb.halted .fac{color:var(--on-fail)}
.phone .rpick{min-height:2.75rem;padding:0 .75rem}
.rpop{position:fixed;left:.75rem;top:2.75rem;width:19rem;z-index:30;padding:.35rem;display:flex;flex-direction:column;box-shadow:var(--pop);white-space:normal}
.opt{display:flex;align-items:center;gap:.6rem;padding:.55rem .6rem;border-radius:var(--r-md);color:var(--text);text-decoration:none;font-size:var(--t-sm);min-height:2.25rem;background:none;border:0;font-family:inherit;text-align:left;cursor:pointer;width:100%}
.opt:hover,.opt.on{background:var(--surface-2)}
.opt.page{border-top:1px solid var(--line);border-radius:0;margin-top:.25rem;color:var(--text-2)}
.n{margin-left:auto;font-size:var(--t-xs);color:var(--text-3);white-space:nowrap}
.n.halted{color:var(--fail)}
.scrim{position:fixed;inset:0;background:rgb(2 6 12/.45);z-index:29}
.phone .opt{min-height:2.75rem}
.phone .rpop{left:0;right:0;top:auto;bottom:0;width:auto;max-height:80dvh;overflow:auto;border-radius:var(--r-lg) var(--r-lg) 0 0;padding:.5rem .5rem 1rem}
</style>
