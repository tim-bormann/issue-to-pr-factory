<!-- prototype: render (the frame, the phone's top line and .is-off) -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, watch, watchEffect } from 'vue';
import { START_LOCATION, useRoute, useRouter } from 'vue-router';
import { connect } from './api';
import AppIcon from './components/base/AppIcon.vue';
import BasePill from './components/base/BasePill.vue';
import AppBanner from './components/shell/AppBanner.vue';
import AppToasts from './components/shell/AppToasts.vue';
import FilterNote from './components/shell/FilterNote.vue';
import PhoneTabs from './components/shell/PhoneTabs.vue';
import RepoPicker from './components/shell/RepoPicker.vue';
import RunRail from './components/shell/RunRail.vue';
import StatusBar from './components/shell/StatusBar.vue';
import { useAccess } from './composables/useAccess';
import { useLayout } from './composables/useLayout';
import { useTheme } from './composables/useTheme';
import { hasSettings } from './router';
import { runKey, useCockpitStore } from './stores/cockpit';
import { useInboxStore } from './stores/inbox';
import { useReposStore } from './stores/repos';
import FactoryEnded from './views/FactoryEnded.vue';
import LoggedOut from './views/LoggedOut.vue';

const store = useCockpitStore();
const layout = useLayout();
const router = useRouter();
const route = useRoute();
// The views the repo filter narrows say so above their content.
const filtered = computed(() => ['live', 'inbox', 'history', 'stats'].includes(String(route.name)));
useTheme();
const inbox = useInboxStore();
const repos = useReposStore();
// A poll, or a run that starts or ends, may change what waits for the owner: the store reads the inbox at most every
// 10 s. An agent's step changes nothing there, and each read costs GitHub points for every target.
watch(() => store.state && JSON.stringify([store.state.nextCheckAt, store.running.map(runKey)]), () => inbox.refresh());
// A new warning may say a target halted: the targets are read again at most every 2 s.
watch(() => store.state, () => repos.refresh());
// The tab names the target and how many wait, so another tab can tell.
watchEffect(() => {
  const repo = store.state?.repo;
  const count = inbox.count;
  document.title = !repo ? 'Cockpit' : `${count > 0 ? `(${count}) ` : ''}${repo} · Cockpit`;
});
// The icon gets an amber dot while something waits, as in the prototype.
watchEffect(() => {
  document.getElementById('favicon')?.setAttribute('href', inbox.count > 0 ? 'icons/favicon-wait.svg' : 'icons/favicon.svg');
});

const offline = computed(() => store.connection === 'offline');
const settings = computed(() => hasSettings(router));
// Where the page opens: nothing until the addresses came.
const where = useAccess().data;

// A screen reader starts reading the new page: focus goes to main when the path changes, not on the first load or a new query.
function focusMain() {
  document.getElementById('main')?.focus();
}
const stopFocus = router.afterEach((to, from, failure) => {
  if (failure || from === START_LOCATION || to.path === from.path) return;
  nextTick(focusMain);
});

let close: (() => void) | undefined;
onMounted(() => {
  void repos.load();
  close = connect({ state: (s) => store.receive(s), lost: () => store.lost(), loggedOut: () => store.loggedOut() });
});
// A stopped factory does not come back: the page stops retrying.
watch(
  () => store.connection,
  (c) => {
    if (c === 'ended') close?.();
  },
);
onUnmounted(() => {
  close?.();
  stopFocus();
});
</script>

<template>
  <LoggedOut v-if="store.connection === 'loggedOut'" />
  <FactoryEnded v-else-if="store.connection === 'ended'" />
  <div
    v-else-if="layout === 'phone'"
    class="app phone"
    :class="{ 'is-off': offline }"
  >
    <a
      href="#main"
      class="skip"
      @click.prevent="focusMain"
    >Skip to content</a>
    <div class="top">
      <RepoPicker v-if="repos.several" />
      <template v-else>
        <AppIcon
          name="factory"
          class="fac"
        />
        <span class="mono repo">{{ store.state?.repo }}</span>
      </template>
      <span class="grow" />
      <BasePill
        v-if="store.halted"
        tone="fail"
        title="The factory starts no new runs"
      >
        <AppIcon name="x" />halted
      </BasePill>
      <BasePill
        v-else-if="offline"
        tone="idle"
        title="The cockpit lost the factory and tries again"
      >
        <AppIcon name="offline" />offline
      </BasePill>
      <RouterLink
        v-if="settings && where?.home"
        to="/settings"
        class="faint home"
        title="Also open on your home network: scan the QR code in Settings"
      >
        <AppIcon name="qr" />home
      </RouterLink>
      <span
        v-else-if="settings && where && !where.home"
        class="faint where"
        data-local
        title="The page opens only on this computer. Set webHost to open it on your phone too (README, Cockpit page)"
      >
        <AppIcon name="monitor" />local
      </span>
    </div>
    <AppBanner />
    <main
      id="main"
      class="scroll"
      tabindex="-1"
    >
      <FilterNote v-if="filtered" />
      <RouterView />
    </main>
    <PhoneTabs :waiting="inbox.count" />
    <AppToasts />
  </div>
  <div
    v-else
    class="app"
    :class="{ 'is-off': offline }"
  >
    <a
      href="#main"
      class="skip"
      @click.prevent="focusMain"
    >Skip to content</a>
    <StatusBar />
    <AppBanner />
    <div class="body">
      <RunRail />
      <main
        id="main"
        class="main"
        tabindex="-1"
      >
        <FilterNote v-if="filtered" />
        <RouterView />
      </main>
    </div>
    <AppToasts />
  </div>
</template>

<style scoped>
.app{display:flex;flex-direction:column;height:100vh;height:100dvh;overflow:hidden}
.body{flex:1;display:flex;min-height:0}
.main{flex:1;min-width:0;overflow:auto;padding:1.25rem 1.5rem 2rem;display:flex;flex-direction:column;gap:1rem}
.is-off .body,.is-off .scroll{opacity:.5;filter:saturate(.25)}
.is-off *{animation-play-state:paused!important}
.top{display:flex;align-items:center;gap:.6rem;padding:.75rem 1rem .5rem;flex:none}
.fac{color:var(--run);font-size:1.2rem}
.repo{font-weight:600}
.grow{flex:1}
.home,.where{display:inline-flex;gap:.3rem;align-items:center;font-size:var(--t-xs);text-decoration:none;min-height:2.75rem}
.skip{position:absolute;left:.5rem;top:.5rem;z-index:60;padding:.5rem .75rem;border-radius:var(--r-md);background:var(--surface);color:var(--text);border:1px solid var(--line-2);transform:translateY(-200%)}
.skip:focus{transform:none}
main:focus{outline:none}
.scroll{flex:1;overflow:auto;padding:0 1rem 1rem;display:flex;flex-direction:column;gap:1rem}
</style>
