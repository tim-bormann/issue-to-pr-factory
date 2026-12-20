<!-- prototype: historyRunH, historyRunSkelH -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { historyRun, pathOf } from '../api';
import AppIcon from '../components/base/AppIcon.vue';
import BaseCard from '../components/base/BaseCard.vue';
import BaseChip from '../components/base/BaseChip.vue';
import IssueTag from '../components/base/IssueTag.vue';
import RepoTag from '../components/base/RepoTag.vue';
import MarkdownText from '../components/base/MarkdownText.vue';
import MoreDetails from '../components/base/MoreDetails.vue';
import RefreshStatus from '../components/base/RefreshStatus.vue';
import RefusalList from '../components/base/RefusalList.vue';
import HistoryRunSkeleton from '../components/history/HistoryRunSkeleton.vue';
import { useCached } from '../composables/useCached';
import { useNow } from '../composables/useNow';
import { useRepoLink } from '../composables/useRepoLink';
import { dateTime, duration, kindTitle, money } from '../model/format';
import { autoMergeShown, lanesOf, outcomeShown, outcomeText, shownRun, timelineOf, waitedMs } from '../model/history';
import { queuedWait } from '../model/inbox';
import { refusalsOfRun } from '../model/refusals';
import { useInboxStore } from '../stores/inbox';
import { useReposStore } from '../stores/repos';
import type { HistoryIssue } from '../types';

const route = useRoute();
const now = useNow();
const repos = useReposStore();
const link = useRepoLink();
// /history/<target>/<issue>: the URL names both.
const issue = computed(() => Number(route.params.issue));
const target = computed(() => String(route.params.target ?? ''));
const read = useCached<HistoryIssue>(
  () => (target.value === '' ? null : pathOf('GET /api/history/:target/:issue', { target: target.value, issue: issue.value })),
  (fresh) => historyRun(target.value, issue.value, fresh),
);
const told = read.data;
// Not found: the target has no run logs for the issue.
const notFound = computed(() => !told.value && read.status.value === 404);
const error = computed(() => (told.value ? null : read.error.value));
const runLink = (index: number) => link(`/history/${encodeURIComponent(target.value)}/${issue.value}`, { run: String(index) });

const run = computed(() => (told.value ? shownRun(told.value.runs, typeof route.query.run === 'string' ? route.query.run : undefined) : undefined));
const outcome = computed(() => (run.value ? outcomeShown(run.value.outcome) : null));
const said = computed(() => (run.value ? outcomeText(run.value.outcome, run.value.text ?? null,
  { detail: run.value.detail ?? null, more: run.value.more ?? null }) : { detail: '', more: null }));
const inbox = useInboxStore();
// The issue was answered and is queued again: its newest run, if stopped, no longer waits for the owner.
const queued = computed(() => {
  const runs = told.value?.runs ?? [];
  if (!run.value || run.value !== runs.at(-1) || run.value.outcome.kind !== 'stopped') return null;
  const q = inbox.queuedAs(issue.value, target.value);
  return q ? `Answered: queued, ${q.waitsFor.length ? queuedWait(q) : 'runs when a slot is free'}` : null;
});
const head = computed(() => (queued.value ? { mark: '↻', label: 'queued', tone: 'oc-unknown' } : outcome.value));
const autoMerge = computed(() => (run.value ? autoMergeShown(run.value) : null));
// When and by whom the issue's pull request was merged; null while it is not merged.
const merged = computed(() => {
  const pr = told.value?.pullRequest;
  if (!pr?.mergedAt) return null;
  return `merged by ${pr.autoMerged ? 'auto-merge' : pr.mergedBy ?? 'someone'} · ${dateTime(Date.parse(pr.mergedAt))}`;
});
const rows = computed(() => (run.value ? timelineOf(run.value, now.value) : []));
const lanes = computed(() => (run.value ? lanesOf(run.value, now.value) : []));
const waited = computed(() => (run.value?.waits.length ? waitedMs(run.value, now.value) : null));
const listed = ref(false);
const last = computed(() => rows.value.filter((r) => r.kind !== 'wait').at(-1));

const pad = (n: number) => String(n).padStart(2, '0');
const hm = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
// The prototype's step marks: done, failed, or, for the last step of a stopped run, waiting.
const state = (r: (typeof rows.value)[number]) => (r.failed ? 'fail' : r === last.value && run.value?.outcome.kind === 'stopped' ? 'wait' : '');
const icon = (s: string) => (s === 'fail' ? 'x' : s === 'wait' ? 'pause' : 'check');
// A block's name shows only where it fits.
const FITS = 12;
</script>

<template>
  <BaseCard
    v-if="notFound"
    class="empty"
  >
    <b>Run not found.</b>
    <RouterLink :to="link('/history')">
      Back to History
    </RouterLink>
  </BaseCard>
  <BaseCard
    v-else-if="error"
    class="empty"
    role="alert"
  >
    <b>Could not load the run.</b>
    <span class="dim small">{{ error }}</span>
    <RouterLink :to="link('/history')">
      Back to History
    </RouterLink>
  </BaseCard>
  <HistoryRunSkeleton v-else-if="!told" />
  <template v-else-if="run && outcome">
    <div class="crumb">
      <RouterLink :to="link('/history')">History</RouterLink><span>/</span><template v-if="repos.several">
        <span>{{ target }}</span><span>/</span>
      </template><span>#{{ told.issue }} {{ run.stage }}</span>
    </div>
    <div class="head">
      <RepoTag :target="target" />
      <IssueTag
        :issue="told.issue"
        big
      />
      <h1
        class="h1 ell"
        :title="told.title ?? ''"
      >
        {{ told.title ?? `#${told.issue}` }}
      </h1>
      <BaseChip title="The stage this run did">
        {{ run.stage }}
      </BaseChip>
      <span
        v-if="head"
        :class="['oc', head.tone]"
        :title="queued ?? undefined"
      >{{ head.mark }} {{ head.label }}</span>
      <span class="grow" />
      <RefreshStatus
        :at="read.at.value"
        :reading="read.loading.value"
        :error="read.error.value"
        @reload="read.reload"
      />
    </div>
    <nav
      v-if="told.runs.length > 1"
      class="runs"
      aria-label="Runs of this issue"
      data-runs
    >
      <span class="faint">{{ told.runs.length }} runs:</span>
      <RouterLink
        v-for="r in told.runs"
        :key="r.index"
        :to="runLink(r.index)"
        :aria-current="r.index === run.index ? 'page' : undefined"
        :title="`Show run ${r.index} of #${told.issue}`"
      >
        run {{ r.index }}
      </RouterLink>
    </nav>
    <div class="sum">
      <BaseCard
        as="div"
        title="How long the factory and its agents worked"
      >
        <div class="lbl">
          machine time
        </div>
        <div class="v">
          {{ duration((run.endedAt - run.startedAt) / 1000) }}
        </div>
      </BaseCard>
      <BaseCard
        v-if="waited !== null"
        as="div"
        class="waited"
        title="How long the run waited for you"
      >
        <div class="lbl">
          waited for you
        </div>
        <div class="v">
          {{ duration(waited / 1000) }}
        </div>
      </BaseCard>
      <BaseCard
        as="div"
        title="What the run cost: an estimate at API list price, not your bill"
      >
        <div class="lbl">
          cost
        </div>
        <div class="v">
          {{ money(run.usage.costUsd ?? 0) }}
        </div>
      </BaseCard>
      <BaseCard
        as="div"
        title="Agent sessions the run started"
      >
        <div class="lbl">
          sessions
        </div>
        <div class="v">
          {{ run.sessions.length }}
        </div>
      </BaseCard>
      <BaseCard
        as="div"
        title="Tool calls the agent was denied"
      >
        <div class="lbl">
          denied
        </div>
        <button
          v-if="run.usage.denials"
          type="button"
          class="v denied"
          :aria-expanded="listed"
          @click="listed = !listed"
        >
          {{ run.usage.denials }}
        </button>
        <div
          v-else
          class="v faint"
        >
          0
        </div>
      </BaseCard>
    </div>
    <BaseCard
      v-if="listed && run.usage.denials"
      class="listed"
      aria-label="Denied"
    >
      <RefusalList :refusals="refusalsOfRun(run)" />
    </BaseCard>
    <div class="split">
      <BaseCard aria-label="Timeline">
        <div class="card-h">
          <h2 class="h2">
            Timeline
          </h2>
        </div>
        <ol class="tl">
          <template
            v-for="(r, i) in rows"
            :key="i"
          >
            <li
              v-if="r.kind === 'wait'"
              class="tr"
            >
              <span class="tt" /><span />
              <div class="ownerwait">
                <b class="wait">waited for you {{ duration(r.ms / 1000) }}</b>
                <span
                  v-if="r.detail"
                  class="dim small"
                >{{ r.detail }}</span>
              </div>
              <span />
            </li>
            <li
              v-else
              class="tr"
            >
              <span class="tt">{{ hm(r.at) }}</span>
              <span :class="['vs', r.kind === 'agent' ? 'a' : 'f', state(r)]"><AppIcon :name="icon(state(r))" /></span>
              <div>
                <div class="tn">
                  <span
                    class="tn-name"
                    :title="r.title || undefined"
                  >{{ r.name }}</span> <BaseChip
                    :kind="r.kind === 'factory' ? 'factory' : 'default'"
                    :title="kindTitle(r.kind)"
                  >
                    {{ r.kind }}
                  </BaseChip><span
                    v-if="r.note"
                    class="faint small"
                  >{{ r.note }}</span><span
                    v-if="state(r) === 'wait' && outcome.note"
                    class="wait small"
                  >⏸ {{ outcome.note }}</span>
                </div>
                <div
                  v-if="r.detail"
                  class="tm"
                >
                  {{ r.detail }}
                </div>
                <MoreDetails
                  v-if="r.decisions.length"
                  class="decisions"
                  label="Decisions"
                >
                  <dl class="pairs">
                    <template
                      v-for="d in r.decisions"
                      :key="d.key"
                    >
                      <dt>{{ d.key }}</dt>
                      <dd>
                        <MarkdownText :text="d.text" />
                      </dd>
                    </template>
                  </dl>
                </MoreDetails>
              </div>
              <span class="td">{{ duration(r.ms / 1000) }}</span>
            </li>
          </template>
        </ol>
      </BaseCard>
      <div class="side">
        <BaseCard aria-label="Who spent the time">
          <div class="card-h plain">
            <h2 class="h2">
              Who spent the time
            </h2>
          </div>
          <div class="lanes">
            <div
              v-for="lane in lanes"
              :key="lane.name"
              class="lane"
            >
              <span class="lane-l">{{ lane.name }}</span>
              <div
                v-for="(b, i) in lane.blocks"
                :key="i"
                :class="['blk', b.tone, { txt: b.width >= FITS }]"
                :style="{ left: `${b.left}%`, width: `${b.width}%` }"
                :title="b.title"
              >
                <template v-if="b.width >= FITS">
                  {{ b.text }}
                </template>
              </div>
            </div>
          </div>
          <div class="gap" />
        </BaseCard>
        <BaseCard
          class="outc"
          data-outcome
        >
          <span class="lbl">Outcome</span>
          <div :class="['oc', 'big', outcome.tone]">
            {{ outcome.mark }} {{ run.stage }} · {{ outcome.label }}
          </div>
          <template v-if="run.outcome.kind === 'pull request'">
            <a
              class="mono dim small"
              :href="run.outcome.url"
              target="_blank"
              rel="noopener"
              title="Open the pull request on GitHub in a new tab"
            >{{ run.outcome.url.replace(/^https:\/\//, '') }} ↗</a>
            <div
              v-if="merged"
              class="dim small"
              data-merged
            >
              {{ merged }}
            </div>
          </template>
          <div
            v-else-if="outcome.note"
            class="dim small"
          >
            {{ outcome.note }}
          </div>
          <div
            v-if="autoMerge"
            :class="['small', autoMerge.failed ? 'fail' : 'dim']"
            data-auto-merge
          >
            {{ autoMerge.text }}
          </div>
          <div
            v-if="said.detail"
            class="dim small reason"
          >
            <MarkdownText
              :text="said.detail"
              inline
            />
          </div>
          <ol
            v-if="run.outcome.kind === 'stopped' && run.outcome.questions.length > 0"
            class="dim small questions"
          >
            <li
              v-for="(q, i) in run.outcome.questions"
              :key="i"
            >
              <MarkdownText
                :text="q"
                inline
              />
            </li>
          </ol>
          <div
            v-if="queued"
            class="dim small"
            data-queued
          >
            {{ queued }}
          </div>
          <MoreDetails v-if="said.more">
            <MarkdownText :text="said.more" />
          </MoreDetails>
        </BaseCard>
      </div>
    </div>
  </template>
</template>

<style scoped>
.empty{padding:2.5rem 1.5rem;display:flex;flex-direction:column;align-items:center;gap:.6rem;text-align:center}
.small{font-size:var(--t-sm)}
.wait{color:var(--wait)}
.fail{color:var(--fail)}
.crumb{font-size:var(--t-sm);color:var(--text-3);display:flex;gap:.4rem}
.crumb a{color:var(--text-2);text-decoration:none}
.head{display:flex;align-items:center;gap:.7rem;flex-wrap:wrap;min-width:0}
.h1{margin:0;font-size:var(--t-xl);font-weight:600;letter-spacing:-.01em;line-height:1.2}
.grow{flex:1}
.ell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;max-width:100%}
.runs{display:flex;gap:.6rem;align-items:baseline;flex-wrap:wrap;font-size:var(--t-sm)}
.runs a{color:var(--text-2);text-decoration:none}.runs a:hover{color:var(--text)}
.runs a[aria-current=page]{color:var(--text);font-weight:600}
.oc{display:inline-flex;align-items:center;gap:.4rem;font-weight:600}
.oc-done{color:var(--done)}.oc-wait{color:var(--wait)}.oc-unknown{color:var(--text-3)}
.oc.big{font-size:var(--t-lg)}
.questions{margin:0;padding-left:1.4rem;display:flex;flex-direction:column;gap:.2rem}
.sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:1rem}
.sum .card{padding:.8rem 1rem}.sum .v{font-family:var(--f-mono);font-size:var(--t-xl);font-weight:500;margin-top:.2rem}
.sum .waited{border-color:color-mix(in srgb,var(--wait) 40%,transparent)}.sum .waited .v{color:var(--wait)}
.denied{color:var(--wait)}
button.denied{display:block;width:100%;text-align:left;padding:0;border:0;background:none;cursor:pointer;text-decoration:underline dotted;text-underline-offset:.2em}
.listed{padding:.8rem 1rem}
.split{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:1rem;align-items:start}
.side{display:flex;flex-direction:column;gap:1rem}
.card-h{display:flex;align-items:center;gap:.6rem;padding:.7rem 1rem;border-bottom:1px solid var(--line);flex-wrap:wrap}
.card-h.plain{border:0}
.h2{margin:0;font-size:var(--t-sm);font-weight:600}
.tl{list-style:none;margin:0;padding:.6rem 0}
.tr{display:grid;grid-template-columns:3.5rem 1.75rem minmax(0,1fr) auto;gap:.75rem;align-items:start;padding:.4rem 1.1rem;position:relative}
.tr::after{content:"";position:absolute;left:calc(1.1rem + 3.5rem + .75rem + .875rem - 1px);top:2.1rem;bottom:-.4rem;width:2px;background:var(--line-2)}
.tr:last-child::after{display:none}
.tt{font-family:var(--f-mono);font-size:var(--t-xs);color:var(--text-3);padding-top:.35rem}
.vs{width:1.75rem;height:1.75rem;display:grid;place-items:center;border:2px solid var(--done);color:var(--done);background:var(--done-bg);font-size:.85rem;position:relative;z-index:1}
.vs.a{border-radius:50%}.vs.f{border-radius:.35rem}
.vs.wait{border-color:var(--wait);color:var(--wait);background:var(--wait-bg)}.vs.fail{border-color:var(--fail);color:var(--fail);background:var(--fail-bg)}
.tn{font-weight:500;display:flex;gap:.5rem;align-items:center;padding-top:.2rem;flex-wrap:wrap}
.tm{font-size:var(--t-xs);color:var(--text-3);font-family:var(--f-mono);margin-top:.15rem}
.td{font-family:var(--f-mono);font-size:var(--t-xs);color:var(--text-2);padding-top:.35rem}
.ownerwait{padding:.75rem .9rem;border-radius:var(--r-md);border:1px dashed var(--wait);background:repeating-linear-gradient(135deg,var(--hatch) 0 6px,transparent 6px 12px);display:flex;flex-direction:column;gap:.2rem}
.lanes{position:relative;padding:0 1.1rem 0 5rem}
.lane{position:relative;height:2.75rem;border-top:1px solid var(--line)}.lane:last-of-type{border-bottom:1px solid var(--line)}
.lane-l{position:absolute;left:-4rem;top:0;bottom:0;display:flex;align-items:center;font-size:var(--t-xs);font-weight:600;color:var(--text-2)}
.blk{position:absolute;top:.5rem;bottom:.5rem;border-radius:.3rem;min-width:.3rem;font-size:var(--t-xs);font-weight:600;display:flex;align-items:center;overflow:hidden;white-space:nowrap}
.blk.txt{padding:0 .35rem}
.b-done{background:var(--done-bg);color:var(--done);border:1px solid color-mix(in srgb,var(--done) 45%,transparent)}
.b-hatch{background:repeating-linear-gradient(135deg,var(--hatch) 0 4px,transparent 4px 8px);color:var(--wait);border:1px dashed var(--wait)}
.b-fail{background:var(--fail-bg);color:var(--fail);border:1px solid var(--fail)}
.gap{height:.9rem}
.outc{padding:1rem 1.1rem;display:flex;flex-direction:column;gap:.5rem}
.decisions{margin-top:.3rem}
dl.pairs{margin:0;display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.3rem .8rem}
dl.pairs dt{font-weight:600;color:var(--text)}
dl.pairs dd{margin:0}
@media (max-width:1100px){.split{grid-template-columns:1fr}}
</style>
