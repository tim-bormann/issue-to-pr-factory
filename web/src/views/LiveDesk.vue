<!-- prototype: liveDeskH, emptyLiveH, liveConnectingH -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from '../components/base/AppIcon.vue';
import BaseCard from '../components/base/BaseCard.vue';
import BaseChip from '../components/base/BaseChip.vue';
import IssueTag from '../components/base/IssueTag.vue';
import RepoTag from '../components/base/RepoTag.vue';
import StatusDot from '../components/base/StatusDot.vue';
import ActivityFeed from '../components/live/ActivityFeed.vue';
import IdleReadout from '../components/live/IdleReadout.vue';
import LiveConnecting from '../components/live/LiveConnecting.vue';
import LiveEmpty from '../components/live/LiveEmpty.vue';
import NotRunning from '../components/live/NotRunning.vue';
import NowReadout from '../components/live/NowReadout.vue';
import RunPipeline from '../components/live/RunPipeline.vue';
import StopButton from '../components/live/StopButton.vue';
import UsageCard from '../components/live/UsageCard.vue';
import { useNow } from '../composables/useNow';
import { askedRun, useShownRun } from '../composables/useShownRun';
import { clock } from '../model/format';
import { runKey, useCockpitStore } from '../stores/cockpit';
import { useSettingsStore } from '../stores/settings';

const store = useCockpitStore();
const now = useNow();
const run = useShownRun();
const route = useRoute();
/** On a run page, the issue asked for. */
const asked = computed(() => askedRun(route));
// An ended run's clocks stop at its end.
const since = (ms: number) => clock(((run.value?.endedAt ?? now.value) - ms) / 1000);
const live = computed(() => store.connection === 'live');

// The idle limit under "Since last step" comes from the settings.
const settings = useSettingsStore();
if (!settings.settings) void settings.load();
</script>

<template>
  <LiveConnecting
    v-if="!store.state"
    :since="store.frozenAt"
  />
  <template v-else-if="!run">
    <NotRunning
      v-if="asked !== null"
      :issue="asked.issue"
      :target="asked.target"
    />
    <LiveEmpty v-else />
  </template>
  <template v-else>
    <div class="top">
      <div class="head">
        <div class="title-row">
          <RepoTag :target="run.target" />
          <IssueTag
            :issue="run.issue"
            big
          />
          <h1
            class="h1 ell"
            :title="run.title ?? ''"
          >
            {{ run.title }}
          </h1>
        </div>
        <div class="meta">
          <BaseChip
            kind="running"
            title="The stage this run is in"
          >
            {{ run.stage }}
          </BaseChip>
          <span
            class="branch"
            title="The branch the run works on"
          ><AppIcon name="branch" /><span class="mono ell">factory/issue-{{ run.issue }}</span></span>
          <a
            :href="`https://github.com/${run.repo ?? store.state?.repo}/issues/${run.issue}`"
            target="_blank"
            rel="noopener"
            title="Open the issue on GitHub in a new tab"
          >Issue<AppIcon name="open" /></a>
        </div>
      </div>
      <StopButton
        v-if="run.status === 'running'"
        :key="runKey(run)"
        :target="run.target ?? ''"
        :issue="run.issue"
      />
    </div>
    <BaseCard aria-label="Run pipeline">
      <div class="hero-h">
        <span class="grow" />
        <div>
          <div class="lbl">
            Elapsed
          </div>
          <div
            class="big mono"
            data-elapsed
          >
            {{ since(run.startedAt) }}
          </div>
        </div>
        <IdleReadout :run="run" />
      </div>
      <div class="hero-b">
        <RunPipeline :run="run" />
        <NowReadout :run="run" />
      </div>
    </BaseCard>
    <div class="bottom">
      <BaseCard
        class="activity"
        aria-label="Activity"
      >
        <div class="card-h">
          <h2 class="h2">
            Activity
          </h2>
          <BaseChip
            v-if="run.session"
            title="The agent session that runs now"
          >
            {{ run.session }}
          </BaseChip>
          <span class="grow" />
          <span class="faint state"><StatusDot :tone="live ? 'run' : 'idle'" />{{ live ? 'live · pauses on hover' : 'not live' }}</span>
        </div>
        <ActivityFeed
          :activity="run.activity"
          :running="run.status === 'running'"
        />
      </BaseCard>
      <UsageCard :run="run" />
    </div>
  </template>
</template>

<style scoped>
.top{display:flex;align-items:flex-start;gap:1rem}
.head{flex:1;min-width:0}
.title-row{display:flex;align-items:center;gap:.6rem;min-width:0}
.h1{margin:0;font-size:var(--t-xl);font-weight:600;letter-spacing:-.01em;line-height:1.2}
.ell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.meta{display:flex;align-items:center;gap:.8rem;flex-wrap:wrap;margin-top:.45rem;font-size:var(--t-sm);color:var(--text-2)}
.meta a{color:var(--text-2);text-decoration:none;display:inline-flex;align-items:center;gap:.3rem}.meta a:hover{color:var(--text)}
.branch{display:inline-flex;align-items:center;gap:.35rem;min-width:0}
.hero-h{display:flex;align-items:flex-start;gap:1.75rem;padding:.85rem 1.25rem;border-bottom:1px solid var(--line);flex-wrap:wrap}
.hero-b{display:flex;min-height:0}
.grow{flex:1}
.big{font-size:var(--t-2xl);font-weight:500;line-height:1;letter-spacing:-.02em;margin-top:.3rem}
.bottom{display:flex;gap:1rem;flex:1;min-height:15rem}
.activity{flex:1;min-width:0;display:flex;flex-direction:column}
.card-h{display:flex;align-items:center;gap:.6rem;padding:.7rem 1rem;border-bottom:1px solid var(--line);flex-wrap:wrap}
.h2{margin:0;font-size:var(--t-sm);font-weight:600}
.state{font-size:var(--t-xs);display:inline-flex;gap:.3rem;align-items:center}
</style>
