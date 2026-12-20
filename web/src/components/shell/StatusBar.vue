<!-- prototype: statusBarH -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import AppIcon from '../base/AppIcon.vue';
import StatusDot from '../base/StatusDot.vue';
import { useAccess } from '../../composables/useAccess';
import { useRepoLink } from '../../composables/useRepoLink';
import { timeOfDay } from '../../model/format';
import { hasSettings } from '../../router';
import { useCockpitStore } from '../../stores/cockpit';
import { useReposStore } from '../../stores/repos';
import FactoryStop from './FactoryStop.vue';
import RepoPicker from './RepoPicker.vue';
import ThemeSwitch from './ThemeSwitch.vue';
import WarningsPopover from './WarningsPopover.vue';

const store = useCockpitStore();
const repos = useReposStore();
const router = useRouter();
const link = useRepoLink();

const phase = computed(() => store.state?.phase);
// The poll line starts with the loop's own count ("2 running" or "0 eligible"), which the bar already shows.
const pollRest = computed(() => (store.state?.poll ?? '').replace(/^(?:\d+ running|0 eligible)(?: · |$)/, ''));
// A usage-limit wait ("usage limit until 14:30") comes first after the count; it gets its own colour.
const pollParts = computed(() => {
  const m = pollRest.value.match(/^(usage limit until [^·]*?)(?: · (.*))?$/);
  return m ? { wait: m[1], rest: m[2] ?? '' } : { wait: '', rest: pollRest.value };
});
// Null before the first check, and once the factory is stopping: then no check comes.
const nextCheckAt = computed(() => store.state?.nextCheckAt ?? null);
const warnings = computed(() => store.state?.warnings ?? []);
const warningTargets = computed(() => store.state?.warningTargets ?? []);
// One warning names its target on the button, while several are served.
const warnTarget = computed(() => (repos.several && warnings.value.length === 1 ? warningTargets.value[0] ?? null : null));
const warnOpen = ref(false);
// Closed once the warnings are gone, so a warning that comes back later does not open them by itself.
watch(() => warnings.value.length, (n) => {
  if (n === 0) warnOpen.value = false;
});
// The home-network link goes to Settings, so it shows only once that page exists.
const settings = computed(() => hasSettings(router));
// Where the page opens: nothing until the addresses came.
const where = useAccess().data;
</script>

<template>
  <header
    class="sb"
    :class="{ halted: store.halted }"
    aria-label="Factory status"
  >
    <RepoPicker v-if="repos.several" />
    <span
      v-else
      class="sb-repo"
      title="The repository the factory works on"
    ><AppIcon
      name="factory"
      class="fac"
    />{{ store.state?.repo }}</span>
    <span
      v-if="store.halted"
      class="sb-i strong"
      title="The factory starts no new runs"
    ><AppIcon name="x" />factory {{ phase }}</span>
    <span
      v-else
      class="sb-i run"
      title="How many runs are going now"
    ><StatusDot tone="run" />running · {{ store.running.length }}</span>
    <RouterLink
      v-for="t in repos.halted"
      :key="t"
      class="sb-i halt"
      :to="link('/repos')"
      data-halted
      title="A fatal error halted this target; the others go on. See Repos"
    >
      <AppIcon name="x" />{{ t }} halted
    </RouterLink>
    <span
      v-if="nextCheckAt !== null"
      class="sb-i"
      title="When the factory next checks GitHub for labelled issues"
    >next check {{ timeOfDay(nextCheckAt) }}</span>
    <span
      v-if="pollRest"
      class="sb-i"
    ><span><span
      v-if="pollParts.wait"
      class="sb-wait"
      title="The factory starts nothing until the usage limit resets"
    >{{ pollParts.wait }}</span>{{ pollParts.wait && pollParts.rest ? ' · ' : '' }}{{ pollParts.rest }}</span></span>
    <span
      v-if="warnings.length"
      class="anchor"
    >
      <button
        class="sb-btn warn"
        type="button"
        data-warnings
        title="Show or hide the warnings"
        :aria-expanded="warnOpen"
        @click="warnOpen = !warnOpen"
      ><AppIcon name="warn" />{{ warnings.length }} warning{{ warnings.length > 1 ? 's' : '' }}{{ warnTarget ? ` · ${warnTarget}` : '' }}</button>
    </span>
    <span class="grow" />
    <FactoryStop />
    <RouterLink
      v-if="settings && where?.home"
      class="sb-btn"
      to="/settings"
      data-home
      title="Also open on your home network: scan the QR code in Settings"
    >
      <AppIcon name="qr" />home network
    </RouterLink>
    <span
      v-else-if="settings && where && !where.home"
      class="sb-i"
      data-local
      title="The page opens only on this computer. Set webHost to open it on your phone too (README, Cockpit page)"
    ><AppIcon name="monitor" />this computer only</span>
    <ThemeSwitch />
  </header>
  <WarningsPopover
    v-model:open="warnOpen"
    :warnings="warnings"
    :targets="repos.several ? warningTargets : []"
  />
</template>

<style scoped>
.sb{display:flex;align-items:center;gap:1.1rem;min-height:2.5rem;padding:0 1rem;border-bottom:1px solid var(--line);background:var(--bg-2);font-size:var(--t-sm);white-space:nowrap;overflow-x:auto;scrollbar-width:none;flex:none}
.sb-i{display:inline-flex;align-items:center;gap:.4rem;color:var(--text-2)}
.sb-i.run{color:var(--run)}
.sb-i.strong{font-weight:600}
.sb-i.halt{color:var(--fail);font-weight:600;text-decoration:none}
.sb-wait{color:var(--wait);font-weight:600}
.sb-repo{font-family:var(--f-mono);font-weight:600;color:var(--text);display:inline-flex;align-items:center;gap:.5rem}
.fac{color:var(--run)}
.sb-btn{display:inline-flex;align-items:center;gap:.4rem;background:transparent;border:1px solid transparent;border-radius:var(--r-sm);padding:.15rem .45rem;color:var(--text-2);cursor:pointer;text-decoration:none}
.sb-btn:hover{background:var(--surface-2);color:var(--text)}
.sb-btn.warn{color:var(--wait)}
/* The stop buttons as tall as the theme switch beside them, so they don't fill the bar. */
.sb :deep(.fs .btn){min-height:1.5rem;padding:0 .5rem;gap:.3rem}
.anchor{position:relative}
.grow{flex:1}
.sb.halted{background:var(--halt-bg);border-color:transparent}
.sb.halted .sb-i,.sb.halted .sb-repo,.sb.halted .sb-btn,.sb.halted .fac,.sb.halted :deep(.fs-t){color:var(--on-fail)}
</style>
