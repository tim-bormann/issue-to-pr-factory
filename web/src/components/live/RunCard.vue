<!-- prototype: runCardH -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import AppIcon from '../base/AppIcon.vue';
import BaseCard from '../base/BaseCard.vue';
import BaseChip from '../base/BaseChip.vue';
import IssueTag from '../base/IssueTag.vue';
import RepoTag from '../base/RepoTag.vue';
import StatusDot from '../base/StatusDot.vue';
import { useNow } from '../../composables/useNow';
import { useCockpitStore } from '../../stores/cockpit';
import { cachedPercent, clock, kindTitle, money, tokens } from '../../model/format';
import type { Run } from '../../types';
import ActivityFeed from './ActivityFeed.vue';
import IdleReadout from './IdleReadout.vue';
import LiveRefusals from './LiveRefusals.vue';
import RunPipeline from './RunPipeline.vue';
import StopButton from './StopButton.vue';

const props = defineProps<{ run: Run }>();
const now = useNow();
const store = useCockpitStore();
// A halted factory parks its runs: the running step waits.
const parked = computed(() => store.halted);
const since = (ms: number) => clock((now.value - ms) / 1000);

/** The step that runs now: the run's last one, while it runs. */
const step = computed(() => (props.run.status === 'running' ? props.run.steps.at(-1) : undefined));
const cached = computed(() => cachedPercent(props.run));
const listed = ref(false);
</script>

<template>
  <BaseCard
    as="article"
    class="rc"
    :aria-label="`#${run.issue} running`"
  >
    <div class="rc-h">
      <div class="rc-top">
        <RepoTag :target="run.target" />
        <IssueTag :issue="run.issue" />
        <BaseChip
          kind="running"
          title="The stage this run is in"
        >
          {{ run.stage }}
        </BaseChip>
        <span class="grow" />
        <StopButton
          :target="run.target ?? ''"
          :issue="run.issue"
          small
        />
      </div>
      <h3 class="rc-title">
        {{ run.title }}
      </h3>
    </div>
    <div class="rc-times">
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
      <IdleReadout
        :run="run"
        fill
      />
    </div>
    <RunPipeline
      :run="run"
      compact
    />
    <div
      v-if="step"
      :class="['now', parked && 'parked']"
    >
      <div class="now-h">
        <AppIcon
          v-if="parked"
          name="pause"
          class="pause"
        />
        <StatusDot
          v-else
          live
        /><b>{{ step.name }}</b>
        <BaseChip
          :kind="step.kind === 'factory' ? 'factory' : 'default'"
          :title="kindTitle(step.kind)"
        >
          {{ step.kind }}
        </BaseChip>
      </div>
      <div
        :class="['mono', 'now-t', parked && 'parked']"
        data-step-time
      >
        {{ since(run.lastStepAt ?? step.at) }}
      </div>
      <div
        class="mono dim cmd ell"
        :title="run.step ?? ''"
      >
        {{ run.step }}
      </div>
    </div>
    <div class="uline">
      <span title="What the run has cost so far: an estimate at API list price, not your bill">cost<b>{{ money(run.costUsd) }}</b></span>
      <span title="Input tokens">in<b>{{ tokens(run.tokensIn) }}</b></span>
      <span title="Share of input tokens read from the cache">cached<b>{{ cached }}%</b></span>
      <span title="Output tokens">out<b>{{ tokens(run.tokensOut) }}</b></span>
      <span title="Agent sessions started">sessions<b>{{ run.sessions }}</b></span>
      <span
        :class="{ denied: run.denials > 0 }"
        title="Tool calls the agent was denied"
      ><button
        v-if="run.denials > 0"
        type="button"
        :aria-expanded="listed"
        @click="listed = !listed"
      >denied<b>{{ run.denials }}</b></button><template v-else>denied<b>{{ run.denials }}</b></template></span>
    </div>
    <div
      v-if="listed && run.denials > 0"
      class="listed"
    >
      <LiveRefusals :run="run" />
    </div>
    <ActivityFeed
      :activity="run.activity"
      :limit="5"
      :running="run.status === 'running'"
    />
  </BaseCard>
</template>

<style scoped>
.rc{display:flex;flex-direction:column;min-width:0}
.rc-h{padding:1rem 1.1rem .8rem;display:flex;flex-direction:column;gap:.55rem;border-bottom:1px solid var(--line)}
.rc-top{display:flex;align-items:center;gap:.5rem}
.rc-title{margin:0;font-size:var(--t-lg);font-weight:600;line-height:1.25;overflow-wrap:anywhere}
.rc-times{display:grid;grid-template-columns:auto minmax(0,1fr);gap:1.25rem;align-items:end;padding:.8rem 1.1rem;border-bottom:1px solid var(--line)}
.grow{flex:1}
.big{font-size:var(--t-2xl);font-weight:500;line-height:1;letter-spacing:-.02em;margin-top:.3rem}
.now{margin:0 1.1rem 1rem;padding:.7rem .85rem;border-radius:var(--r-md);background:var(--run-bg);border:1px solid color-mix(in srgb,var(--run) 30%,transparent);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.15rem .75rem;align-items:center}
.now.parked{background:var(--wait-bg);border-color:color-mix(in srgb,var(--wait) 30%,transparent)}
.pause{color:var(--wait)}
.now-h{display:flex;align-items:center;gap:.5rem;min-width:0}
.now-t{font-size:var(--t-2xl);font-weight:500;color:var(--run);line-height:1;grid-row:span 2}.now-t.parked{color:var(--wait)}
.cmd{font-size:var(--t-sm)}
.ell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.uline{display:flex;gap:1.1rem;flex-wrap:wrap;padding:.7rem 1.1rem;border-top:1px solid var(--line);font-size:var(--t-xs);color:var(--text-3)}
.uline b{font-family:var(--f-mono);font-weight:500;color:var(--text);font-size:var(--t-sm);margin-left:.25rem}
.uline .denied{color:var(--wait);font-weight:600}.uline .denied b{color:inherit}
.uline button{padding:0;border:0;background:none;color:inherit;cursor:pointer;text-decoration:underline dotted;text-underline-offset:.2em}
.listed{padding:0 1.1rem .8rem}
.rc .feed{border-top:1px solid var(--line);max-height:10rem;flex:none}
.rc :deep(.fr){grid-template-columns:1rem 4.4rem 1rem 3rem minmax(0,1fr) auto;padding:.3rem 1.1rem}
</style>
