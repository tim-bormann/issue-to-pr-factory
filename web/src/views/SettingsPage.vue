<!-- prototype: settingsH -->
<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from '../components/base/AppIcon.vue';
import BaseCard from '../components/base/BaseCard.vue';
import BaseChip from '../components/base/BaseChip.vue';
import AccessCard from '../components/settings/AccessCard.vue';
import SettingRow from '../components/settings/SettingRow.vue';
import { useRepoLink } from '../composables/useRepoLink';
import { sourceTitle, trustText, whereToChange } from '../model/settings';
import { useSettingsStore } from '../stores/settings';

const store = useSettingsStore();
// Read again on each visit: the files or another tab may have changed them.
void store.load();

const operating = computed(() => store.settings?.settings.filter((s) => s.editable) ?? []);
// The factory-wide settings the page only shows; a target's own, which the server marks, are on the Repos page.
const trust = computed(() => store.settings?.settings.filter((s) => !s.editable && !s.perTarget) ?? []);
const link = useRepoLink();
// A factory-wide setting changes in local.mjs, unless a target's file still sets it: then in that file.
const target = computed(() => String(store.settings?.settings.find((s) => s.key === 'target')?.value ?? '<target>'));
</script>

<template>
  <h1 class="h1">
    Settings
  </h1>
  <AccessCard />
  <BaseCard aria-label="Operating settings">
    <div class="sec-c-h">
      <h2>Operating settings</h2><span class="dim sub">change them here; the file keeps its own value underneath</span>
      <span class="grow" />
      <span class="smeta"><BaseChip :title="sourceTitle('default')">default</BaseChip><BaseChip :title="sourceTitle('target')">target</BaseChip><BaseChip
        class="src-local"
        :title="sourceTitle('local')"
      >local.mjs</BaseChip><BaseChip
        class="src-page"
        :title="sourceTitle('page')"
      >page</BaseChip></span>
    </div>
    <div
      v-if="store.error && !store.settings"
      class="note err"
    >
      <AppIcon name="x" /><span>{{ store.error }}</span>
    </div>
    <SettingRow
      v-for="s in operating"
      :key="s.key"
      :setting="s"
    />
  </BaseCard>
  <BaseCard aria-label="Trust settings">
    <div class="sec-c-h">
      <h2>Trust settings</h2><BaseChip
        class="ro"
        title="These change only in the file"
      >
        <AppIcon name="lock" />read-only
      </BaseChip>
    </div>
    <div class="note trust-note">
      <AppIcon
        name="shield"
        class="note-i"
      /><span>These hold for every repo and change only in the file. What runs, what the sandbox can reach and what merges
        without you are set per repo: see <RouterLink :to="link('/repos')">Repos</RouterLink>.</span>
    </div>
    <div
      v-for="s in trust"
      :key="s.key"
      class="lock"
    >
      <span class="sn">{{ s.key }}</span>
      <span class="v">{{ trustText(s.value) }}</span>
      <span class="where"><AppIcon name="lock" />change in <span class="mono">{{ whereToChange(s.source === 'target' ? 'target' : 'local', target) }}</span></span>
    </div>
  </BaseCard>
</template>

<style scoped>
.h1{margin:0;font-size:var(--t-xl);font-weight:600;letter-spacing:-.01em;line-height:1.2}
.sec-c-h{display:flex;align-items:baseline;gap:.75rem;padding:1rem 1.25rem;border-bottom:1px solid var(--line);flex-wrap:wrap}
.sec-c-h h2{margin:0;font-size:var(--t-lg);font-weight:600}
.sub{font-size:var(--t-sm)}
.grow{flex:1}
.smeta{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;font-size:var(--t-xs);color:var(--text-3)}
.chip.src-page{color:var(--run);border-color:color-mix(in srgb,var(--run) 45%,transparent);background:var(--run-bg)}
.chip.src-local{color:var(--text);border-color:var(--text-3)}
.chip.ro{display:inline-flex;gap:.3rem;align-items:center}
.note{padding:.7rem .9rem;border-radius:var(--r-md);background:var(--surface-2);border:1px solid var(--line);font-size:var(--t-sm);color:var(--text-2);display:flex;gap:.6rem;align-items:flex-start}
.note-i{margin-top:.15rem}
.trust-note{margin:1rem 1.25rem .5rem}
.err{margin:1rem 1.25rem;color:var(--fail)}
.lock{display:grid;grid-template-columns:12rem minmax(0,1fr) auto;gap:1.25rem;align-items:center;padding:.7rem 1.25rem;border-bottom:1px solid var(--line)}
.lock:last-child{border-bottom:0}
.lock .sn{font-family:var(--f-mono);font-weight:600;font-size:var(--t-sm)}
.lock .v{font-family:var(--f-mono);font-size:var(--t-sm);overflow-wrap:anywhere}
.where{font-size:var(--t-xs);color:var(--text-3);display:inline-flex;gap:.35rem;align-items:center;white-space:nowrap}
@media (max-width:1100px){.lock{grid-template-columns:1fr}.where{white-space:normal}}
</style>
