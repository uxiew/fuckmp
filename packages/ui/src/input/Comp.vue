<template fmp-mode="native">
  <input class="fmp-ui-input" :value="value" :placeholder="props.placeholder"
    :disabled="props.disabled" @input="onInput" />
</template>

<script setup lang="ts">
import type { InputProps } from './types'

const props = withDefaults(defineProps<InputProps>(), { placeholder: '', disabled: false })
const value = defineModel<string>('value', { default: '' })

function onInput(event: { detail: { value: string } }) {
  value.value = event.detail.value
}
</script>

<style scoped>
.fmp-ui-input {
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--fmp-ui-border-color, #a7b1c2);
  border-radius: var(--fmp-ui-radius, 8px);
  color: var(--fmp-ui-text-color, #182032);
}
</style>
