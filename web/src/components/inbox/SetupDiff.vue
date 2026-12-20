<!-- prototype: the .diff part of inboxCardH, checkDiffRead -->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { call } from '../../api';
import AppIcon from '../base/AppIcon.vue';
import { type DiffFile, filesOf } from '../../model/diff';

const props = defineProps<{ target: string; issue: number }>();
const emit = defineEmits<{ progress: [p: { sha: string; read: number; total: number }] }>();

const sha = ref('');
const files = ref<(DiffFile & { open: boolean; read: boolean })[]>([]);
const error = ref('');
const loaded = ref(false);
const read = computed(() => files.value.filter((f) => f.read).length);
const bodies = ref<Record<number, HTMLElement>>({});

function tell() {
  emit('progress', { sha: sha.value, read: read.value, total: files.value.length });
}

/**
 * A file counts as read once its diff was scrolled to the end; one too short to scroll, as soon as it shows; one with
 * no lines (a binary file, a mode change, a rename), once it is opened.
 */
function check(i: number) {
  const el = bodies.value[i];
  const file = files.value[i];
  if (file && !file.read && file.open && file.lines.length === 0) {
    file.read = true;
    tell();
    return;
  }
  // An element with no height is not laid out yet, so nobody saw it.
  if (!el || !file || file.read || el.scrollHeight === 0) return;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) {
    file.read = true;
    tell();
  }
}

async function toggle(i: number) {
  files.value[i].open = !files.value[i].open;
  await nextTick();
  check(i);
}

onMounted(async () => {
  const r = await call('GET /api/items/:target/:n/setup-diff', { target: props.target, n: props.issue });
  loaded.value = true;
  if (!r.ok) {
    error.value = r.error;
    return;
  }
  sha.value = r.answer.sha;
  files.value = filesOf(r.answer.diff).map((f, i) => ({ ...f, open: i === 0, read: false }));
  tell();
  await nextTick();
  check(0);
});
</script>

<template>
  <div
    v-if="error"
    class="err"
    role="alert"
  >
    {{ error }}
  </div>
  <template v-else-if="loaded">
    <div class="diff">
      <template
        v-for="(file, i) in files"
        :key="file.name"
      >
        <button
          class="df-h"
          type="button"
          :aria-expanded="file.open"
          title="Show or hide this file's change; scroll it to the end to mark it read"
          @click="toggle(i)"
        >
          <AppIcon
            name="chevR"
            class="chev"
          /><span class="mono">{{ file.name }}</span><span
            v-if="file.read"
            class="readmark"
          >✔ read</span><span class="grow" /><span
            class="mono add-n"
            title="Lines added"
          >+{{ file.add }}</span><span
            class="mono del-n"
            title="Lines removed"
          >−{{ file.del }}</span>
        </button>
        <div
          v-if="file.open"
          :ref="(el) => { if (el) bodies[i] = el as HTMLElement; else delete bodies[i]; }"
          class="df-b"
          tabindex="0"
          :aria-label="`${file.name} diff`"
          @scroll="check(i)"
        >
          <div
            v-for="(line, k) in file.lines"
            :key="k"
            :class="['dl', { add: line.sign === '+', del: line.sign === '-', hunk: line.sign === '@' }]"
          >
            <span class="n">{{ line.n }}</span><span class="s">{{ line.sign === '@' ? '' : line.sign }}</span><span class="c">{{ line.text }}</span>
          </div>
        </div>
      </template>
    </div>
    <div
      class="prog"
      role="progressbar"
      aria-label="Diff read"
      aria-valuemin="0"
      :aria-valuemax="files.length"
      :aria-valuenow="read"
    >
      <span :style="{ width: `${files.length ? (read / files.length) * 100 : 0}%` }" />
    </div>
  </template>
</template>

<style scoped>
.diff{border:1px solid var(--line);border-radius:var(--r-md);overflow:hidden}
.df-h{display:flex;align-items:center;gap:.5rem;padding:.45rem .7rem;background:var(--surface-2);border:0;border-bottom:1px solid var(--line);font-size:var(--t-sm);width:100%;color:var(--text);cursor:pointer;text-align:left;min-height:2.25rem}
.df-h+.df-h,.df-b+.df-h{border-top:1px solid var(--line)}
.df-h .ico{transition:transform var(--d-fast)}.df-h[aria-expanded=true] .ico.chev{transform:rotate(90deg)}
.df-b{overflow:auto;max-height:12rem;font-family:var(--f-mono);font-size:var(--t-xs);line-height:1.65;background:var(--surface)}
.dl{display:grid;grid-template-columns:2.5rem 1.1rem max-content;white-space:pre;padding-right:1rem}
.dl .n{color:var(--text-3);text-align:right;padding-right:.5rem;user-select:none}
.dl.add{background:var(--add)}.dl.add .s,.dl.add .c{color:var(--done)}
.dl.del{background:var(--del)}.dl.del .s,.dl.del .c{color:var(--fail)}
.dl.hunk{color:var(--run);background:var(--run-bg)}
.dl .c{color:var(--text-2)}
.readmark{font-size:var(--t-xs);color:var(--done)}
.grow{flex:1}
.add-n{color:var(--done)}.del-n{color:var(--fail)}
.prog{height:.3rem;border-radius:9px;background:var(--line-2);overflow:hidden}.prog>span{display:block;height:100%;background:var(--run);transition:width .3s}
.err{font-size:var(--t-sm);color:var(--fail)}
</style>
