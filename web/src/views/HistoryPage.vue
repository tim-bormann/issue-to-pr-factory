<!-- prototype: historyH, historySkelH -->
<script setup lang="ts">
import { computed, reactive } from 'vue';
import { useRouter } from 'vue-router';
import { history, pathOf } from '../api';
import AppIcon from '../components/base/AppIcon.vue';
import BaseCard from '../components/base/BaseCard.vue';
import BaseChip from '../components/base/BaseChip.vue';
import IssueTag from '../components/base/IssueTag.vue';
import RepoTag from '../components/base/RepoTag.vue';
import RefreshStatus from '../components/base/RefreshStatus.vue';
import HistorySkeleton from '../components/history/HistorySkeleton.vue';
import { useCached } from '../composables/useCached';
import { useNow } from '../composables/useNow';
import { useRepoLink } from '../composables/useRepoLink';
import { ago, duration, money } from '../model/format';
import { filterRuns, OUTCOME_MARKS, OUTCOMES, outcomeShown, STAGES, totals, type HistoryFilter } from '../model/history';
import { useReposStore } from '../stores/repos';
import type { CockpitApi, HistoryItem, Tagged } from '../types';

const router = useRouter();
const now = useNow();
const told = useCached<CockpitApi['GET /api/history']['answer']>(pathOf('GET /api/history', {}), history);
const repos = useReposStore();
const repoLink = useRepoLink();
// Only the runs of the target the repo filter keeps.
const runs = computed(() => told.data.value?.runs.filter((r) => repos.shows(r.target)) ?? null);
const error = computed(() => (runs.value ? null : told.error.value));
const filter = reactive<HistoryFilter>({ q: '', stage: 'all', outcome: 'all' });
const rows = computed(() => filterRuns(runs.value ?? [], filter));
const sum = computed(() => totals(rows.value));
const when = (at: number) => { const a = ago(at, now.value); return a === 'now' ? a : `${a} ago`; };
const link = (r: Tagged<HistoryItem>) => repoLink(repos.pathTo('history', r.issue, r.target), { run: String(r.index) });
</script>

<template>
  <div class="head">
    <h1 class="h1">
      History
    </h1>
    <span
      v-if="runs"
      class="dim"
    >{{ runs.length }} runs</span>
    <span class="grow" />
    <RefreshStatus
      v-if="told.at.value !== null"
      :at="told.at.value"
      :reading="told.loading.value"
      :error="told.error.value"
      @reload="told.reload"
    />
  </div>
  <div class="tools">
    <label class="search"><AppIcon name="Grep" /><span class="sr">Search runs</span><input
      v-model="filter.q"
      type="search"
      placeholder="Search by #number or title"
    ></label>
    <label><span class="sr">Stage</span><select
      v-model="filter.stage"
      data-filter="stage"
      title="Show only runs of this stage"
    >
      <option value="all">All stages</option>
      <option
        v-for="s in STAGES"
        :key="s"
        :value="s"
      >{{ s }}</option>
    </select></label>
    <label><span class="sr">Outcome</span><select
      v-model="filter.outcome"
      data-filter="outcome"
      title="Show only runs that ended this way"
    >
      <option value="all">All outcomes</option>
      <option
        v-for="o in OUTCOMES"
        :key="o"
        :value="o"
      >{{ OUTCOME_MARKS[o] }} {{ o }}</option>
    </select></label>
    <span class="grow" />
    <span
      v-if="runs"
      class="faint total"
      data-totals
      title="What the runs shown cost (an estimate at API list price, not your bill), and how long they ran"
    >total <b class="mono">{{ money(sum.costUsd) }}</b> · <b class="mono">{{ duration(sum.seconds) }}</b> machine</span>
  </div>
  <BaseCard
    v-if="error"
    class="empty"
    role="alert"
  >
    <b>Could not load the history.</b>
    <span class="dim small">{{ error }}</span>
  </BaseCard>
  <HistorySkeleton v-else-if="!runs" />
  <BaseCard
    v-else-if="rows.length"
    class="tbl-wrap"
  >
    <table>
      <thead>
        <tr>
          <th scope="col">
            Issue
          </th>
          <th scope="col">
            Stage
          </th>
          <th scope="col">
            Outcome
          </th>
          <th
            scope="col"
            class="r"
            title="Agent sessions the run started"
          >
            Sessions
          </th>
          <th
            scope="col"
            class="r"
            title="How long the run took"
          >
            Duration
          </th>
          <th
            scope="col"
            class="r"
            title="What the run cost: an estimate at API list price, not your bill"
          >
            Cost
          </th>
          <th
            scope="col"
            class="r"
            title="Tool calls the agent was denied"
          >
            Denied
          </th>
          <th
            scope="col"
            class="r"
          >
            When
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="r in rows"
          :key="`${r.target}#${r.issue}-${r.index}`"
          @click="router.push(link(r))"
        >
          <td>
            <div class="ti">
              <RepoTag :target="r.target" /><IssueTag :issue="r.issue" /><RouterLink
                :to="link(r)"
                @click.stop
              >
                {{ r.title ?? `#${r.issue}` }}
              </RouterLink>
            </div>
          </td>
          <td>
            <BaseChip title="The stage this run did">
              {{ r.stage }}
            </BaseChip>
          </td>
          <td>
            <span :class="['oc', outcomeShown(r.outcome).tone]">{{ outcomeShown(r.outcome).mark }} {{ outcomeShown(r.outcome).label }} <small v-if="outcomeShown(r.outcome).note">{{ outcomeShown(r.outcome).note }}</small></span>
          </td>
          <td class="r mono">
            {{ r.sessionCount }}
          </td>
          <td class="r mono">
            {{ duration((r.endedAt - r.startedAt) / 1000) }}
          </td>
          <td class="r mono">
            {{ money(r.usage.costUsd ?? 0) }}
          </td>
          <td
            class="r mono"
            :class="r.usage.denials ? 'denied' : 'faint'"
          >
            {{ r.usage.denials ?? 0 }}
          </td>
          <td class="r faint">
            {{ when(r.endedAt) }}
          </td>
        </tr>
      </tbody>
    </table>
  </BaseCard>
  <BaseCard
    v-else-if="runs"
    class="empty"
  >
    <div class="em-i">
      <AppIcon name="Grep" />
    </div>
    <b>No runs match.</b>
    <span class="dim small">Try another number, stage or outcome.</span>
  </BaseCard>
</template>

<style scoped>
.head{display:flex;align-items:baseline;gap:1rem}
.h1{margin:0;font-size:var(--t-xl);font-weight:600;letter-spacing:-.01em;line-height:1.2}
.tools{display:flex;gap:.75rem;align-items:center;flex-wrap:wrap}
.search{display:flex;align-items:center;gap:.5rem;padding:0 .7rem;height:2.25rem;border-radius:var(--r-md);border:1px solid var(--line-2);background:var(--surface);color:var(--text-3);width:20rem;max-width:100%}
.search input{border:0;background:transparent;flex:1;outline:none;min-width:0;padding:0}
select,input[type=search]{font:inherit;font-size:var(--t-sm);border-radius:var(--r-md);border:1px solid var(--line-2);background:var(--surface);color:var(--text)}
.search input[type=search]{border:0;background:transparent}
select{height:2.25rem;padding:0 .6rem}
.grow{flex:1}
.total{font-size:var(--t-sm)}.total b{color:var(--text)}
.small{font-size:var(--t-sm)}
.tbl-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:var(--t-sm)}
th{text-align:left;font-size:var(--t-xs);letter-spacing:.06em;text-transform:uppercase;color:var(--text-3);font-weight:600;padding:.65rem .8rem;border-bottom:1px solid var(--line);white-space:nowrap}
th.r,td.r{text-align:right}
td{padding:.6rem .8rem;border-bottom:1px solid var(--line);white-space:nowrap}
tbody tr{cursor:pointer}tbody tr:hover{background:var(--surface-2)}tbody tr:last-child td{border-bottom:0}
.ti{display:flex;gap:.5rem;align-items:baseline;max-width:24rem}
.ti a{text-decoration:none;font-weight:500;overflow:hidden;text-overflow:ellipsis}.ti a:hover{text-decoration:underline}
.oc{display:inline-flex;align-items:center;gap:.4rem;font-weight:600}
.oc-done{color:var(--done)}.oc-wait{color:var(--wait)}.oc-unknown{color:var(--text-3)}
.oc small{font-weight:400;color:var(--text-3);font-size:var(--t-xs)}
.denied{color:var(--wait);font-weight:600}
.empty{padding:2.5rem 1.5rem;display:flex;flex-direction:column;align-items:center;gap:.6rem;text-align:center}
.em-i{width:3rem;height:3rem;border-radius:50%;display:grid;place-items:center;border:1px dashed var(--line-2);color:var(--text-3);font-size:1.3rem}
</style>
