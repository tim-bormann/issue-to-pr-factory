<!-- prototype: inboxH, inboxSkelH -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import BaseButton from '../components/base/BaseButton.vue';
import BaseCard from '../components/base/BaseCard.vue';
import InboxCard from '../components/inbox/InboxCard.vue';
import InboxEmpty from '../components/inbox/InboxEmpty.vue';
import InboxError from '../components/inbox/InboxError.vue';
import InboxSkeleton from '../components/inbox/InboxSkeleton.vue';
import { useLayout } from '../composables/useLayout';
import { type Filter, shown } from '../model/inbox';
import { useShownInbox } from '../composables/useShownInbox';
import { itemKey, useInboxStore } from '../stores/inbox';
import { useReposStore } from '../stores/repos';

const store = useInboxStore();
const repos = useReposStore();
// What the repo filter keeps: the counts and lists below are of the chosen target only.
const inRepo = useShownInbox();
const all = inRepo.items;
const backlog = computed(() => store.backlog.filter((b) => repos.shows(b.item.target)));
const layout = useLayout();
const filter = ref<Filter>('all');
const items = computed(() => shown(all.value, filter.value, backlog.value));
const count = (f: Filter) => shown(all.value, f, backlog.value).length;
const FILTERS: [Filter, string][] = [['all', 'All'], ['stopped', 'Stopped'], ['setup', 'Setup'], ['ready', 'Ready'], ['backlog', 'Backlog']];
/** What each filter keeps, shown on hover. */
const KEEPS: Record<Filter, string> = {
  all: 'Show every item', stopped: 'Show only stopped runs', setup: 'Show only setups that wait for approval', ready: 'Show only issues ready to approve',
  backlog: 'Show only issues kept for later',
};
/** What an empty filter says (not in the prototype). */
const NONE: Record<Filter, string> = {
  all: '', stopped: 'Nothing stopped.', setup: 'No setup waits for approval.', ready: 'No issue is ready to approve.',
  backlog: 'No issue is in the backlog.',
};
// On a phone the page has no filters, only a Backlog toggle: it shows all, or the backlog.
const kept = computed(() => (layout.value !== 'phone' ? items.value : filter.value === 'backlog' ? backlog.value : all.value));
const onBacklog = computed(() => filter.value === 'backlog');
// Nothing waits: All says so, and so does any other filter while the backlog is empty too. Backlog says it is empty.
const nothing = computed(() => !all.value.length && (filter.value === 'all' || (!backlog.value.length && filter.value !== 'backlog')));

onMounted(() => void store.load());
</script>

<template>
  <div class="head">
    <h1 class="h1">
      Inbox
    </h1>
    <span
      v-if="all.length"
      class="dim"
    >{{ all.length }} wait for you · newest first</span>
    <span class="grow" />
    <div
      v-if="layout !== 'phone' && !store.loading"
      class="filters"
      role="group"
      aria-label="Filter"
    >
      <button
        v-for="[f, label] in FILTERS"
        :key="f"
        type="button"
        :aria-pressed="filter === f"
        :title="KEEPS[f]"
        @click="filter = f"
      >
        {{ label }} <span class="mono">{{ count(f) }}</span>
      </button>
    </div>
    <div
      v-if="layout === 'phone' && !store.loading"
      class="toggle"
    >
      <button
        type="button"
        data-phone-backlog
        :aria-pressed="onBacklog"
        :title="onBacklog ? KEEPS.all : KEEPS.backlog"
        @click="filter = onBacklog ? 'all' : 'backlog'"
      >
        Backlog <span class="mono">{{ backlog.length }}</span>
      </button>
    </div>
  </div>
  <InboxSkeleton
    v-if="store.loading"
    :one="layout === 'phone'"
  />
  <InboxError
    v-else-if="store.unread"
    :error="store.error ?? ''"
  />
  <div
    v-else-if="kept.length"
    :class="['icols', { one: layout === 'phone' }]"
  >
    <InboxCard
      v-for="entry in kept"
      :key="`${entry.kind}-${itemKey(entry.item)}`"
      :entry="entry"
    />
  </div>
  <InboxEmpty v-else-if="nothing" />
  <BaseCard
    v-else
    class="empty"
  >
    <b>{{ NONE[filter] }}</b>
    <BaseButton
      variant="ghost"
      data-all
      :title="KEEPS.all"
      @click="filter = 'all'"
    >
      Show all {{ all.length }}
    </BaseButton>
  </BaseCard>
</template>

<style scoped>
.head{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}
.h1{margin:0;font-size:var(--t-xl);font-weight:600;letter-spacing:-.01em;line-height:1.2}
.grow{flex:1}
.filters,.toggle{display:flex;gap:.35rem;flex-wrap:wrap}
.filters button,.toggle button{font-size:var(--t-sm);padding:.3rem .7rem;border-radius:999px;border:1px solid var(--line-2);background:transparent;color:var(--text-2);cursor:pointer;display:inline-flex;gap:.4rem;align-items:center}
.filters button[aria-pressed=true],.toggle button[aria-pressed=true]{background:var(--surface-3);color:var(--text);border-color:var(--text-3)}
.icols{display:grid;grid-template-columns:repeat(auto-fill,minmax(26rem,1fr));gap:1rem;align-items:start}
.icols.one{grid-template-columns:minmax(0,1fr)}
.empty{padding:2.5rem 1.5rem;display:flex;flex-direction:column;align-items:center;gap:.6rem;text-align:center}
</style>
