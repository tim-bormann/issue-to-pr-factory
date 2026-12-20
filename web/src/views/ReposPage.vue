<!-- prototype: reposH -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import AppIcon from '../components/base/AppIcon.vue';
import BaseCard from '../components/base/BaseCard.vue';
import BasePill from '../components/base/BasePill.vue';
import StatusDot from '../components/base/StatusDot.vue';
import { useLayout } from '../composables/useLayout';
import { useRepoCounts } from '../composables/useRepoCounts';
import { useRepoLink } from '../composables/useRepoLink';
import { trustText } from '../model/settings';
import { useReposStore } from '../stores/repos';
import type { TargetInfo } from '../types';

const repos = useReposStore();
const layout = useLayout();
const link = useRepoLink();
const counts = useRepoCounts();
// Read again on each visit: a target may have halted, or local.mjs changed.
void repos.load();

const list = computed(() => repos.list ?? []);
const paused = computed(() => list.value.filter((t) => t.state === 'paused').length);
const open = ref(new Set<string>());
const toggle = (target: string) => {
  const next = new Set(open.value);
  if (!next.delete(target)) next.add(target);
  open.value = next;
};

const TONES = { running: 'run', halted: 'fail', paused: 'idle', 'left out': 'idle' } as const;
const dash = (n: number | null) => (n === null ? '—' : String(n));
// Ends a sentence that the factory's error leaves open.
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

type Part = { text: string; mono?: true };
/** Why a target does not run, in parts whose file names and commands are set in monospace; null for one that runs. */
function noteOf(t: TargetInfo): Part[] | null {
  const run: Part = { text: `npm start -- ${t.target}`, mono: true };
  if (t.state === 'halted') return [{ text: `${sentence(t.error ?? 'It halted')} Its running issues were parked; the other repos go on. It starts again with the factory.` }];
  if (t.state === 'paused') return [{ text: 'Paused in ' }, { text: 'local.mjs', mono: true }, { text: '. ' }, run, { text: ' serves it anyway.' }];
  if (t.state === 'left out') {
    return t.error ? [{ text: `${sentence(t.error)} The other repos go on; it starts again with the factory.` }]
      : [{ text: 'Not named when the factory started. ' }, run, { text: ' serves it.' }];
  }
  return null;
}

// What runs, what the sandbox can reach and what merges without the owner come first, as on Settings before.
const FIRST = ['setup', 'setupHosts', 'setupWrite', 'checks', 'hosts', 'autoMerge'];
const rank = (key: string) => (FIRST.includes(key) ? FIRST.indexOf(key) : FIRST.length);
/** A target's shown-only settings in the page's order, each with its text and whether it warns. */
function settingsOf(t: TargetInfo) {
  return [...t.settings].sort((a, b) => rank(a.key) - rank(b.key)).map((s) => {
    const warn = s.key === 'setupHosts' && s.value === null;
    return { key: s.key, text: warn ? '⚠ not set — setup has the full network' : trustText(s.value), warn };
  });
}
const whereOf = (t: TargetInfo) => `targets/${t.target}.mjs${t.settings.some((s) => s.source === 'local') ? ' or local.mjs' : ''}`;
</script>

<template>
  <RouterLink
    v-if="layout === 'phone'"
    class="dim back"
    :to="link('/live')"
    title="Back to Live"
  >
    <AppIcon name="back" />Back
  </RouterLink>
  <div class="head">
    <h1
      class="h1"
      v-text="'Repos'"
    /><span
      v-if="repos.list"
      class="dim"
    >{{ list.length }} targets{{ paused ? ` · ${paused} paused` : '' }} · one factory serves them all</span>
  </div>
  <p
    v-if="repos.error && !repos.list"
    role="alert"
    class="err"
  >
    Could not read the targets: {{ repos.error }}
  </p>
  <div class="rows">
    <BaseCard
      v-for="t in list"
      :key="t.target"
      :class="['rp', { halted: t.state === 'halted', paused: t.state === 'paused' }]"
      :data-target="t.target"
      :aria-label="t.target"
    >
      <button
        type="button"
        class="rp-row"
        :aria-expanded="open.has(t.target)"
        :title="open.has(t.target) ? 'Hide its warnings and settings' : 'Show its warnings and settings'"
        @click="toggle(t.target)"
      >
        <StatusDot :tone="TONES[t.state]" />
        <BasePill :tone="TONES[t.state]">
          {{ t.state }}
        </BasePill>
        <span
          class="mono name"
          data-name
        >{{ t.target }}</span>
        <span
          class="faint mono where-r"
          data-repo
        >{{ t.repo === null ? 'settings not read' : `${t.repo} · ${t.baseBranch}` }}</span>
        <span class="grow" />
        <span
          class="faint counts"
          data-counts
        ><b class="mono run">{{ counts(t.target).running }}</b> running · <b class="mono">{{ dash(counts(t.target).queued) }}</b> queued · <b
          :class="['mono', { wait: counts(t.target).stopped }]"
        >{{ dash(counts(t.target).stopped) }}</b> stopped</span>
        <span
          v-if="t.warnings.length"
          class="warns"
        ><AppIcon name="warn" /> {{ t.warnings.length }} warning{{ t.warnings.length > 1 ? 's' : '' }}</span>
        <AppIcon
          :name="open.has(t.target) ? 'chevD' : 'chevR'"
          class="chev"
        />
      </button>
      <div
        v-if="noteOf(t)"
        :class="['note', t.state === 'halted' ? 'fail' : 'faint']"
        data-note
      >
        <span
          v-for="(p, i) in noteOf(t)"
          :key="i"
          :class="{ mono: p.mono }"
        >{{ p.text }}</span>
      </div>
      <div
        v-if="open.has(t.target)"
        class="more"
        data-more
      >
        <div
          v-for="(w, i) in t.warnings"
          :key="i"
          class="warn-l"
        >
          <AppIcon name="warn" />{{ w }}
        </div>
        <dl
          v-if="t.settings.length"
          class="rp-dl"
        >
          <template
            v-for="s in settingsOf(t)"
            :key="s.key"
          >
            <dt>{{ s.key }}</dt><dd :class="{ wait: s.warn }">
              {{ s.text }}
            </dd>
          </template>
        </dl>
        <div
          class="faint shown"
          data-where
        >
          <AppIcon name="lock" />shown only · change in <span class="mono">{{ whereOf(t) }}</span>
        </div>
      </div>
    </BaseCard>
  </div>
</template>

<style scoped>
.back{display:inline-flex;gap:.3rem;align-items:center;min-height:2.75rem;text-decoration:none;align-self:flex-start}
.head{display:flex;align-items:baseline;gap:1rem;flex-wrap:wrap}
.h1{margin:0;font-size:var(--t-xl);font-weight:600;letter-spacing:-.01em;line-height:1.2}
.err{margin:0;color:var(--fail);font-size:var(--t-sm)}
.rows{display:flex;flex-direction:column;gap:.75rem}
.rp.halted{border-color:color-mix(in srgb,var(--fail) 45%,transparent)}
.rp.paused{opacity:.8}
.rp-row{display:flex;align-items:center;gap:.75rem;padding:.9rem 1.1rem;flex-wrap:wrap;width:100%;background:none;border:0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.name{font-weight:600}
.where-r{font-size:var(--t-xs)}
.grow{flex:1}
.counts{font-size:var(--t-sm)}
.counts .run{color:var(--run)}
.counts .wait{color:var(--wait)}
.warns{color:var(--wait);font-size:var(--t-sm);display:inline-flex;gap:.3rem;align-items:center}
.chev{color:var(--text-3)}
.note{padding:0 1.1rem .9rem;font-size:var(--t-sm)}
.note.fail{color:var(--fail)}
.more{border-top:1px solid var(--line);padding:.9rem 1.1rem;display:flex;flex-direction:column;gap:.75rem}
.warn-l{display:flex;gap:.5rem;color:var(--wait);font-size:var(--t-sm)}
.rp-dl{display:grid;grid-template-columns:10rem minmax(0,1fr);gap:.4rem 1rem;margin:0;font-size:var(--t-sm)}
.rp-dl dt{font-family:var(--f-mono);color:var(--text-2)}
.rp-dl dd{margin:0;font-family:var(--f-mono);overflow-wrap:anywhere}
.rp-dl dd.wait{color:var(--wait)}
.shown{font-size:var(--t-xs);display:flex;gap:.35rem;align-items:center}
@media (max-width:639px){.rp-dl{grid-template-columns:1fr}.rp-dl dd{margin-bottom:.4rem}}
</style>
