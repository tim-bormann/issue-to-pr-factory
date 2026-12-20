<!-- prototype: inboxCardH -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { call } from '../../api';
import AppIcon from '../base/AppIcon.vue';
import BaseButton from '../base/BaseButton.vue';
import BaseCard from '../base/BaseCard.vue';
import BaseChip from '../base/BaseChip.vue';
import BasePill from '../base/BasePill.vue';
import IssueTag from '../base/IssueTag.vue';
import RepoTag from '../base/RepoTag.vue';
import MarkdownText from '../base/MarkdownText.vue';
import MoreDetails from '../base/MoreDetails.vue';
import { useNow } from '../../composables/useNow';
import { useRepoLink } from '../../composables/useRepoLink';
import { ago } from '../../model/format';
import type { Item } from '../../model/inbox';
import { itemKey, useInboxStore } from '../../stores/inbox';
import AnswerForm from './AnswerForm.vue';
import ConfidenceBar from './ConfidenceBar.vue';
import SetupDiff from './SetupDiff.vue';

const props = withDefaults(defineProps<{ entry: Item; compact?: boolean }>(), { compact: false });

const store = useInboxStore();
const router = useRouter();
const now = useNow();
const repoLink = useRepoLink();
const n = computed(() => props.entry.item.number);
// The item's target: every call about the item names it.
const target = computed(() => props.entry.item.target);
// The item as the store keeps it, and its key in the store's busy and answering lists.
const item = computed(() => ({ target: target.value, number: n.value }));
const key = computed(() => itemKey(item.value));
const busy = computed(() => store.busy.includes(key.value));
const at = computed(() => (props.entry.kind === 'ready' || props.entry.kind === 'backlog' ? null : props.entry.item.at));
const when = computed(() => {
  if (at.value === null) return '';
  const a = ago(Date.parse(at.value), now.value);
  return a === 'now' ? a : `${a} ago`;
});
const stop = computed(() => (props.entry.kind === 'ready' || props.entry.kind === 'backlog' ? null : props.entry.item));
// The server splits the stop: its reason's first paragraph, and the whole reason when it says more.
const detail = computed(() => ({ detail: stop.value?.detail ?? '', more: stop.value?.more ?? null }));
const notClear = computed(() => stop.value?.confidence != null && stop.value?.needs != null);
const plural = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`;
// What blocked a not-clear stop, in words; empty when the stop names nothing, and the card looks as it always did.
const blockers = computed(() => {
  const s = stop.value;
  if (!s?.blockers) return [];
  const { contradictions, wrongClaims, low } = s.blockers;
  return [
    ...(s.confidence != null && s.needs != null && s.confidence < s.needs ? [`confidence ${s.confidence}`] : []),
    ...(contradictions.length ? [plural(contradictions.length, 'contradiction')] : []),
    ...(wrongClaims.length ? [plural(wrongClaims.length, 'wrong claim')] : []),
    ...low.map((name) => `${name} 1/3`),
  ];
});
const blocked = computed(() => blockers.value.length > 0);
const passed = computed(() => blocked.value && stop.value?.confidence != null && stop.value?.needs != null
  && stop.value.confidence >= stop.value.needs);
// The questions a not-clear stop asks, as text; their lettered options stay under Details.
const questions = computed(() => stop.value?.blockers?.questions ?? []);
// A blocked card's detail is the first contradiction, else the first wrong claim; its Details hold the whole stop.
const shown = computed(() => {
  if (!blocked.value) return detail.value;
  const b = stop.value?.blockers;
  // `more` is the whole reason after the heading, as the server gives it.
  return { detail: b?.contradictions[0] ?? b?.wrongClaims[0] ?? '', more: detail.value.more };
});
// A ready or backlog card shows the start of the issue; a longer body is whole under its fold.
const START = 600;
const body = computed(() => (props.entry.kind === 'ready' || props.entry.kind === 'backlog' ? props.entry.item.body : ''));
const start = computed(() => body.value.slice(0, START));
const open = computed(() => store.answering.includes(key.value));
const progress = ref({ sha: '', read: 0, total: 0 });
const allRead = computed(() => progress.value.total > 0 && progress.value.read === progress.value.total);
const short = computed(() => (progress.value.sha || (props.entry.kind === 'setup' ? props.entry.item.sha : null) || '').slice(0, 7));
const files = computed(() => (props.entry.kind === 'setup' ? props.entry.item.files : []));

function setAnswering(on: boolean) {
  const others = store.answering.filter((a) => a !== key.value);
  store.answering = on ? [...others, key.value] : others;
}

/** Opens or closes the answer form; a compact card opens it on the inbox page. */
async function answer() {
  if (props.compact) {
    setAnswering(true);
    await router.push('/inbox');
  } else setAnswering(!open.value);
}

function retryNow() {
  void store.act(item.value, () => call('POST /api/items/:target/:n/retry', { target: target.value, n: n.value }, {}), `#${n.value} retry queued`);
}

async function post(text: string) {
  if (await store.act(item.value, () => call('POST /api/items/:target/:n/retry', { target: target.value, n: n.value }, { answer: text }), `Answer posted on #${n.value} · retry queued`)) {
    setAnswering(false);
  }
}

function approve(stage: 'implement' | 'explore') {
  void store.act(item.value, () => call('POST /api/issues/:target/:n/approve', { target: target.value, n: n.value }, { stage }), `#${n.value} labelled agent:${stage}`);
}

function backlog(on: boolean) {
  void store.act(item.value, () => call('POST /api/issues/:target/:n/backlog', { target: target.value, n: n.value }, { backlog: on }), on ? `#${n.value} put in the backlog` : `#${n.value} back to ready`);
}

function approveCommit() {
  const { sha } = progress.value;
  void store.act(item.value, () => call('POST /api/items/:target/:n/approve-setup', { target: target.value, n: n.value }, { sha }), `Setup approved for ${sha.slice(0, 7)} · runs on the next poll`);
}
</script>

<template>
  <RouterLink
    v-if="entry.kind === 'setup' && compact"
    v-slot="{ href, navigate }"
    :to="repoLink('/inbox')"
    custom
  >
    <BaseCard
      as="a"
      class="ic link"
      :href="href"
      @click="navigate"
    >
      <div class="ic-b">
        <div class="ic-h">
          <RepoTag :target="entry.item.target" /><IssueTag :issue="n" /><span class="ic-title">{{ entry.item.title }}</span><BaseChip
            v-if="entry.item.stage"
            title="The stage the run stopped in"
          >
            {{ entry.item.stage }}
          </BaseChip><span class="ic-meta"><BasePill
            tone="draft"
            title="Protected files changed: setup waits for you to read and approve them"
          >
            <AppIcon name="lock" />setup approval
          </BasePill><span
            v-if="when"
            class="faint when"
          >{{ when }}</span></span>
        </div>
        <div class="ic-reason sm">
          protected files changed
        </div>
        <div class="mono dim small files">
          {{ [...files, short].filter(Boolean).join(' · ') }}
        </div>
      </div>
    </BaseCard>
  </RouterLink>
  <BaseCard
    v-else
    as="article"
    class="ic"
    :aria-label="`#${n} ${entry.kind === 'setup' ? 'setup approval' : entry.kind}`"
  >
    <div class="ic-b">
      <div class="ic-h">
        <RepoTag :target="entry.item.target" />
        <a
          class="issue"
          :href="entry.item.url"
          target="_blank"
          rel="noopener"
          title="Open the issue on GitHub in a new tab"
        ><IssueTag :issue="n" /><span class="ic-title">{{ entry.item.title }}</span></a><BaseChip
          v-if="stop?.stage"
          title="The stage the run stopped in"
        >
          {{ stop.stage }}
        </BaseChip><span class="ic-meta"><BasePill
          v-if="entry.kind === 'stopped'"
          tone="wait"
          title="The run stopped and waits for you"
        >
          ⏸ stopped
        </BasePill><BasePill
          v-else-if="entry.kind === 'ready'"
          tone="run"
          title="Nobody has picked a stage yet: choose Implement or Explore"
        >
          ○ ready to approve
        </BasePill><BasePill
          v-else-if="entry.kind === 'backlog'"
          tone="idle"
          title="Kept open to build later: take it back to ready to approve it"
        >
          ◌ in the backlog
        </BasePill><BasePill
          v-else
          tone="draft"
          title="Protected files changed: setup waits for you to read and approve them"
        >
          <AppIcon name="lock" />setup approval
        </BasePill><span
          v-if="when"
          class="faint when"
        >{{ when }}</span></span>
      </div>
      <template v-if="entry.kind === 'stopped'">
        <div class="ic-reason">
          {{ blocked ? `Blocked by: ${blockers.join(' · ')}` : entry.item.label ?? 'waits for you' }}<BaseChip
            v-if="entry.item.reworks"
            :title="`the issue has been round ${entry.item.reworks} times`"
          >
            ×{{ entry.item.reworks }}
          </BaseChip>
        </div>
        <div
          v-if="passed"
          class="small passed"
        >
          ✓ confidence {{ entry.item.confidence }} (needs {{ entry.item.needs }})
        </div>
        <ConfidenceBar
          v-else-if="entry.item.confidence != null && entry.item.needs != null"
          :confidence="entry.item.confidence"
          :needs="entry.item.needs"
        />
        <div
          v-if="!blocked || shown.detail"
          class="dim small detail"
        >
          <MarkdownText
            :text="shown.detail"
            inline
          />
        </div>
        <ol
          v-if="blocked && questions.length > 0"
          class="dim small questions"
        >
          <li
            v-for="(q, i) in questions"
            :key="i"
          >
            <MarkdownText
              :text="q"
              inline
            />
          </li>
        </ol>
        <MoreDetails v-if="shown.more && !compact">
          <MarkdownText :text="shown.more" />
        </MoreDetails>
        <MoreDetails
          v-if="entry.item.writeup && !compact"
          label="Write-up"
          data-writeup
        >
          <MarkdownText :text="entry.item.writeup" />
        </MoreDetails>
      </template>
      <template v-else-if="entry.kind === 'ready' || entry.kind === 'backlog'">
        <MarkdownText
          class="dim small detail"
          :text="start"
        />
        <MoreDetails
          v-if="body.length > START && !compact"
          label="Whole issue"
        >
          <MarkdownText :text="body" />
        </MoreDetails>
        <div
          v-if="entry.item.priority || entry.item.effort"
          class="chips"
        >
          <BaseChip
            v-if="entry.item.priority"
            :title="`Priority: ${entry.item.priority}`"
          >
            {{ entry.item.priority }}
          </BaseChip><BaseChip
            v-if="entry.item.effort"
            :title="`Effort: ${entry.item.effort}`"
          >
            {{ entry.item.effort }}
          </BaseChip>
        </div>
      </template>
      <template v-else>
        <div class="ic-reason">
          protected files changed
        </div>
        <div class="dim small">
          Setup will not run on this branch until you have read the change. Only protected files are shown.<template v-if="short">
            Commit <span class="mono">{{ short }}</span>.
          </template>
        </div>
        <SetupDiff
          :target="target"
          :issue="n"
          @progress="progress = $event"
        />
      </template>
    </div>
    <div
      v-if="entry.kind === 'stopped'"
      class="ic-a"
    >
      <template v-if="notClear">
        <BaseButton
          variant="primary"
          data-answer
          title="Write an answer on the issue, then run the stage again"
          @click="answer"
        >
          <AppIcon name="answer" />Answer and retry
        </BaseButton>
        <BaseButton
          data-retry
          title="Run the stopped stage again"
          :disabled="busy"
          @click="retryNow"
        >
          Retry
        </BaseButton>
      </template>
      <template v-else>
        <BaseButton
          variant="primary"
          data-retry
          title="Run the stopped stage again"
          :disabled="busy"
          @click="retryNow"
        >
          <AppIcon name="retry" />Retry
        </BaseButton>
        <BaseButton
          data-answer
          title="Write an answer on the issue, then run the stage again"
          @click="answer"
        >
          <AppIcon name="answer" />Answer and retry
        </BaseButton>
      </template>
      <span class="grow" />
      <a
        v-if="!compact"
        class="gh"
        :href="entry.item.url"
        target="_blank"
        rel="noopener"
        title="Open the issue on GitHub in a new tab"
      >Open on GitHub<AppIcon name="open" /></a>
    </div>
    <div
      v-else-if="entry.kind === 'ready'"
      class="ic-a tight"
    >
      <BaseButton
        variant="primary"
        data-implement
        title="Label agent:implement: the factory writes a pull request"
        :disabled="busy"
        @click="approve('implement')"
      >
        Implement
      </BaseButton>
      <BaseButton
        data-explore
        title="Label agent:explore: an agent investigates and reports, no code change"
        :disabled="busy"
        @click="approve('explore')"
      >
        Explore
      </BaseButton>
      <BaseButton
        variant="ghost"
        size="sm"
        data-backlog
        title="Label backlog: keep the issue open and out of Ready, to build later"
        :disabled="busy"
        @click="backlog(true)"
      >
        Backlog
      </BaseButton>
      <a
        v-if="!compact"
        class="gh end"
        :href="entry.item.url"
        target="_blank"
        rel="noopener"
        title="Open the issue on GitHub in a new tab"
      >Open on GitHub<AppIcon name="open" /></a>
    </div>
    <div
      v-else-if="entry.kind === 'backlog'"
      class="ic-a"
    >
      <BaseButton
        data-unbacklog
        title="Remove the backlog label: the issue is ready to approve again"
        :disabled="busy"
        @click="backlog(false)"
      >
        Back to ready
      </BaseButton>
      <span class="grow" />
      <a
        v-if="!compact"
        class="gh"
        :href="entry.item.url"
        target="_blank"
        rel="noopener"
        title="Open the issue on GitHub in a new tab"
      >Open on GitHub<AppIcon name="open" /></a>
    </div>
    <div
      v-else
      class="ic-a"
    >
      <BaseButton
        variant="primary"
        data-approve
        title="Let setup run for this commit"
        :disabled="!allRead || busy"
        @click="approveCommit"
      >
        <AppIcon name="check" />Approve setup for <span class="mono">{{ short }}</span>
      </BaseButton>
      <span
        class="faint hint"
        data-approvehint
      >{{ allRead ? 'Setup runs on the next poll.' : `Read every file to the end first (${progress.read} of ${progress.total || files.length}).` }}</span>
    </div>
    <AnswerForm
      v-if="entry.kind === 'stopped' && open && !compact"
      :issue="n"
      :busy="busy"
      @post="post"
      @cancel="setAnswering(false)"
    />
  </BaseCard>
</template>

<style scoped>
.ic{display:flex;flex-direction:column}
.link{text-decoration:none;color:inherit}
.ic-b{padding:1rem 1.15rem;display:flex;flex-direction:column;gap:.6rem}
.ic-h{display:flex;align-items:center;gap:.55rem;flex-wrap:wrap}
.ic-title{font-weight:600}
/* Badge and age, at the right; on a narrow card they wrap to the next line together. */
.ic-meta{display:inline-flex;align-items:center;gap:.55rem;margin-left:auto;white-space:nowrap}
.issue{display:inline-flex;align-items:center;gap:.55rem;flex-wrap:wrap;min-width:0;color:inherit;text-decoration:none}
.issue:hover>*{text-decoration:underline}
.ic-reason{font-size:var(--t-lg);font-weight:600;display:flex;align-items:center;gap:.5rem}
.ic-reason.sm{font-size:var(--t-md)}
.ic-a{display:flex;gap:.5rem;flex-wrap:wrap;padding:.8rem 1.15rem;border-top:1px solid var(--line);align-items:center}
.grow{flex:1}
.when,.hint{font-size:var(--t-xs)}
.small{font-size:var(--t-sm)}
.passed{color:var(--text-2);font-weight:600}
.questions{margin:0;padding-left:1.4rem;display:flex;flex-direction:column;gap:.2rem}
.chips{display:flex;gap:.4rem;flex-wrap:wrap;align-items:center}
.gh{font-size:var(--t-sm);font-weight:600;display:inline-flex;align-items:center;justify-content:center;gap:.45rem;min-height:2.25rem;padding:0 .9rem;border-radius:var(--r-md);border:1px solid transparent;color:var(--text-2);text-decoration:none;white-space:nowrap}
.gh:hover{background:var(--surface-2);color:var(--text)}
/* The ready row holds three buttons and the link: the link takes the spacer's place, the row and the link have less room around them, so all four
   fit on one row at the 4-column card width. */
.ic-a.tight{gap:.4rem}
.gh.end{margin-left:auto;padding:0 .35rem}
.phone .gh{min-height:2.95rem;font-size:var(--t-md)}
</style>
