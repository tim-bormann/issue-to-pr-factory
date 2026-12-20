<!-- prototype: livePhoneH, liveConnectingH -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import BaseCard from '../components/base/BaseCard.vue';
import StatusDot from '../components/base/StatusDot.vue';
import InboxCard from '../components/inbox/InboxCard.vue';
import InboxEmpty from '../components/inbox/InboxEmpty.vue';
import InboxError from '../components/inbox/InboxError.vue';
import InboxSkeleton from '../components/inbox/InboxSkeleton.vue';
import LiveConnecting from '../components/live/LiveConnecting.vue';
import LiveEmpty from '../components/live/LiveEmpty.vue';
import PhoneRunCard from '../components/live/PhoneRunCard.vue';
import FactoryStop from '../components/shell/FactoryStop.vue';
import WarningsPopover from '../components/shell/WarningsPopover.vue';
import { runKey, useCockpitStore } from '../stores/cockpit';
import { useShownInbox } from '../composables/useShownInbox';
import { itemKey, useInboxStore } from '../stores/inbox';
import { useRepoLink } from '../composables/useRepoLink';
import { useReposStore } from '../stores/repos';

const store = useCockpitStore();
const inbox = useInboxStore();
const repos = useReposStore();
const link = useRepoLink();
// What the repo filter keeps.
const shown = useShownInbox();
const runs = shown.running;
const warnings = computed(() => store.state?.warnings ?? []);
const warnOpen = ref(false);
/** An inbox was read, so the page knows what waits (not while it loads or could never be read). */
const known = computed(() => inbox.inbox !== null);

/** The state card's heading, its tone and the line under it. */
const head = computed(() => {
  if (store.connection === 'offline') return { text: 'Factory offline', tone: 'idle', sub: 'reconnecting…' } as const;
  if (store.halted) return { text: 'Halted', tone: 'fail', sub: `factory ${store.state?.phase}` } as const;
  return { text: 'All fine', tone: 'run', sub: shown.count.value || !known.value ? '' : 'nothing waits for you' } as const;
});
</script>

<template>
  <LiveConnecting
    v-if="!store.state"
    :since="store.frozenAt"
    phone
  />
  <template v-else>
    <BaseCard
      class="state"
      aria-label="Factory state"
    >
      <div class="head">
        <StatusDot :tone="head.tone" /><span :class="['head-t', head.tone]">{{ head.text }}</span>
        <span class="grow" />
        <FactoryStop />
      </div>
      <div
        v-if="head.sub"
        class="dim head-sub"
      >
        {{ head.sub }}
      </div>
      <div class="counts">
        <div data-count="running">
          <div class="mono n run">
            {{ runs.length }}
          </div>
          <div class="faint n-l">
            running
          </div>
        </div>
        <div data-count="waiting">
          <div class="mono n wait">
            {{ known ? shown.count.value : '—' }}
          </div>
          <div class="faint n-l">
            wait for you
          </div>
        </div>
        <div data-count="queued">
          <div class="mono n">
            {{ known ? shown.queued.value.length : '—' }}
          </div>
          <div class="faint n-l">
            queued
          </div>
        </div>
      </div>
      <div class="faint foot">
        <span>poll <span class="mono dim">{{ store.state?.poll ?? '—' }}</span></span>
        <template v-if="warnings.length">
          <span>·</span>
          <button
            class="linkbtn"
            type="button"
            data-warnings
            title="Show or hide the warnings"
            :aria-expanded="warnOpen"
            @click="warnOpen = !warnOpen"
          >
            ⚠ {{ warnings.length }} warning{{ warnings.length > 1 ? 's' : '' }}
          </button>
        </template>
      </div>
    </BaseCard>
    <WarningsPopover
      v-model:open="warnOpen"
      :warnings="warnings"
      :targets="repos.several ? store.state?.warningTargets : []"
    />
    <section
      class="list"
      aria-label="Waits for you"
    >
      <div class="sec-h">
        <h2>Waits for you</h2>
        <RouterLink
          :to="link('/inbox')"
          class="dim all"
        >
          all{{ known ? ` ${shown.count.value}` : '' }}
        </RouterLink>
      </div>
      <InboxCard
        v-for="entry in shown.items.value.slice(0, 2)"
        :key="`${entry.kind}-${itemKey(entry.item)}`"
        :entry="entry"
        compact
      />
      <InboxSkeleton
        v-if="inbox.loading"
        :cards="1"
        one
      />
      <InboxError
        v-else-if="inbox.unread"
        :error="inbox.error ?? ''"
      />
      <InboxEmpty v-else-if="!shown.count.value" />
    </section>
    <section
      class="list"
      aria-label="Running"
    >
      <div class="sec-h">
        <h2>Running</h2>
        <span class="faint mono">{{ runs.length }}</span>
      </div>
      <PhoneRunCard
        v-for="run in runs"
        :key="runKey(run)"
        :run="run"
      />
      <LiveEmpty v-if="!runs.length" />
    </section>
  </template>
</template>

<style scoped>
.state{padding:1rem;display:flex;flex-direction:column;gap:.75rem}
.head{display:flex;align-items:center;gap:.6rem}
.grow{flex:1}
.head-t{font-size:1.375rem;font-weight:600;color:var(--text)}
.head-t.fail{color:var(--fail)}.head-t.idle{color:var(--text-2)}
.head-sub{font-size:var(--t-sm);margin-top:-.4rem}
.counts{display:grid;grid-template-columns:repeat(3,1fr);gap:.5rem}
.n{font-size:2rem;font-weight:500;line-height:1}.n.run{color:var(--run)}.n.wait{color:var(--wait)}
.n-l{font-size:var(--t-xs);margin-top:.25rem}
.foot{font-size:var(--t-xs);display:flex;gap:.5rem;flex-wrap:wrap;border-top:1px solid var(--line);padding-top:.6rem}
.linkbtn{background:none;border:0;padding:0;font:inherit;font-weight:600;cursor:pointer;color:var(--wait);text-decoration:none}
.list{display:flex;flex-direction:column;gap:.6rem}
.all{font-size:var(--t-sm)}
.sec-h{display:flex;justify-content:space-between;align-items:baseline}
.sec-h h2{margin:0;font-size:var(--t-lg)}
</style>
