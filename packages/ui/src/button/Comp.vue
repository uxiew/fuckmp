<template fmp-mode="native">
  <button class="fmp-ui-button" :class="[
    'fmp-ui-button--' + props.type,
    'fmp-ui-button--' + props.size,
    { 'fmp-ui-button--round': props.round }
  ]" :disabled="props.disabled || props.loading" :loading="props.loading" @tap="handleClick">
    <slot name="icon" />
    <slot />
  </button>
</template>

<script setup lang="ts">
import type { ButtonProps } from './types'

const props = withDefaults(defineProps<ButtonProps>(), {
  type: 'default', size: 'medium', round: false, disabled: false, loading: false
})
const emit = defineEmits<{ click: [event: unknown] }>()

function handleClick(event: unknown) {
  if (!props.disabled && !props.loading) emit('click', event)
}
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-button {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  column-gap: 6px;
  white-space: nowrap;
  margin: 0;
  padding: 0 14px;
  border-radius: var(--fmp-ui-radius, 8px);
  background: var(--fmp-ui-surface, #fff);
  color: var(--fmp-ui-text-color, #182032);
  font-size: 15px;
}
.fmp-ui-button--primary {
  background: var(--fmp-ui-primary-color, #2458c6);
  color: var(--fmp-ui-on-primary, #fff);
}
.fmp-ui-button--small { font-size: 13px; padding: 0 10px; }
.fmp-ui-button--large { font-size: 17px; padding: 0 18px; }
.fmp-ui-button--round { border-radius: 100px; }
</style>
