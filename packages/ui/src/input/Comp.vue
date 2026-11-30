<template fmp-mode="native">
  <view class="fmp-ui-input-frame" :class="{ 'fmp-ui-input-frame--focused': focused && !props.disabled }">
    <input class="fmp-ui-input" :value="value" :placeholder="props.placeholder"
      :disabled="props.disabled" @input="onInput" @focus="onFocus" @blur="onBlur" />
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { InputProps } from './types'

const props = withDefaults(defineProps<InputProps>(), { placeholder: '', disabled: false })
const value = defineModel<string>('value', { default: '' })
const focused = ref(false)

function onFocus() {
  if (!props.disabled) focused.value = true
}

function onBlur() {
  focused.value = false
}

function onInput(event: Event | { detail: { value: string } }) {
  if ('detail' in event && typeof event.detail === 'object') {
    value.value = event.detail.value
  } else if ('target' in event) {
    const field = event.target as HTMLInputElement | null
    if (field) value.value = field.value
  }
}
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-input-frame {
  border: 2px solid transparent;
  border-radius: var(--fmp-ui-input-focus-radius, 10px);
}
.fmp-ui-input-frame--focused {
  border-color: var(--fmp-ui-input-focus-ring, rgba(36, 88, 198, .16));
}
.fmp-ui-input-frame--focused .fmp-ui-input {
  border-color: var(--fmp-ui-input-focus-border, var(--fmp-ui-primary-color, #2458c6));
}
.fmp-ui-input {
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--fmp-ui-border-color, #a7b1c2);
  border-radius: var(--fmp-ui-radius, 8px);
  color: var(--fmp-ui-text-color, #182032);
}
</style>
