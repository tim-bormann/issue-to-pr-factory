<!-- prototype: stopBtnH -->
<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { call } from '../../api';
import AppIcon from '../base/AppIcon.vue';
import BaseButton from '../base/BaseButton.vue';
import BaseCard from '../base/BaseCard.vue';
import { useToasts } from '../../composables/useToasts';

const props = withDefaults(defineProps<{ target: string; issue: number; small?: boolean }>(), { small: false });

const { toast } = useToasts();
const open = ref(false);
const busy = ref(false);
const root = ref<HTMLElement | null>(null);
const keep = ref<InstanceType<typeof BaseButton> | null>(null);

async function toggle() {
  open.value = !open.value;
  if (!open.value) return;
  await nextTick();
  (keep.value?.$el as HTMLElement | undefined)?.focus();
}

async function confirm() {
  if (busy.value) return;
  busy.value = true;
  const r = await call('POST /api/runs/:target/:issue/stop', { target: props.target, issue: props.issue });
  busy.value = false;
  open.value = false;
  if (r.ok) toast({ text: `#${props.issue} stopped`, icon: 'pause', tone: 'wait' });
  else toast({ text: r.error, icon: 'warn', tone: 'fail' });
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) open.value = false;
}
function onClick(e: MouseEvent) {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false;
}
onMounted(() => {
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', onClick);
});
onUnmounted(() => {
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('click', onClick);
});
</script>

<template>
  <span
    ref="root"
    class="anchor"
  >
    <BaseButton
      variant="stop"
      :size="small ? 'sm' : 'md'"
      :aria-expanded="open"
      title="Stop this run: it parks and keeps its work"
      @click="toggle"
    ><AppIcon name="stop" />Stop</BaseButton>
    <BaseCard
      v-if="open"
      as="div"
      class="pop"
      role="dialog"
      aria-label="Confirm stop"
    >
      <b>Stop #{{ issue }}?</b>
      <div class="dim sub">The run parks and keeps its work.</div>
      <div class="acts">
        <BaseButton
          ref="keep"
          variant="ghost"
          data-keep
          title="Close this and let the run go on"
          @click="open = false"
        >Keep running</BaseButton>
        <BaseButton
          variant="danger"
          data-confirm
          title="Stop the run now"
          :disabled="busy"
          @click="confirm"
        >Stop run</BaseButton>
      </div>
    </BaseCard>
  </span>
</template>

<style scoped>
.anchor{position:relative;flex:none}
.pop{position:absolute;right:0;top:calc(100% + .5rem);width:20rem;max-width:calc(100vw - 2rem);padding:1rem;z-index:20;display:flex;flex-direction:column;gap:.8rem;box-shadow:var(--pop);white-space:normal}
.sub{font-size:var(--t-sm);margin-top:-.5rem}
.acts{display:flex;gap:.5rem;justify-content:flex-end}
</style>
