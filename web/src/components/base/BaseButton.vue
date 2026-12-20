<!-- prototype: .btn -->
<script setup lang="ts">
withDefaults(
  defineProps<{ variant?: 'default' | 'primary' | 'stop' | 'danger' | 'ghost'; size?: 'md' | 'sm' | 'icon' }>(),
  { variant: 'default', size: 'md' },
);
</script>

<template>
  <button
    type="button"
    :class="['btn', variant !== 'default' && `btn-${variant}`, size !== 'md' && `btn-${size}`]"
  >
    <slot />
  </button>
</template>

<style scoped>
.btn{font-size:var(--t-sm);font-weight:600;display:inline-flex;align-items:center;justify-content:center;gap:.45rem;min-height:2.25rem;padding:0 .9rem;border-radius:var(--r-md);border:1px solid var(--line-2);background:var(--surface-2);color:var(--text);cursor:pointer;text-decoration:none;white-space:nowrap;transition:background var(--d-fast),border-color var(--d-fast),color var(--d-fast)}
.btn:hover{background:var(--surface-3)}.btn:active{transform:translateY(1px)}
.btn-primary{background:var(--run);border-color:var(--run);color:var(--on-run)}.btn-primary:hover{background:var(--run);filter:brightness(1.1)}
.btn-stop:hover{color:var(--fail);border-color:var(--fail);background:var(--fail-bg)}
.btn-danger{background:var(--fail);border-color:var(--fail);color:var(--on-fail)}.btn-danger:hover{background:var(--fail);filter:brightness(1.08)}
.btn-ghost{background:transparent;border-color:transparent;color:var(--text-2)}.btn-ghost:hover{background:var(--surface-2);color:var(--text)}
.btn-sm{min-height:1.9rem;padding:0 .65rem;font-size:var(--t-xs)}
.btn-icon{width:2.25rem;padding:0}
.btn[disabled]{opacity:.45;cursor:not-allowed;filter:none;transform:none}
.phone .btn{min-height:2.95rem;font-size:var(--t-md)}
</style>
