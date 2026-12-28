<template fmp-mode="native">
  <view class="fmp-ui-checkbox-group"><slot /></view>
</template>

<script setup lang="ts">
import { computed, provide } from 'vue'
import type { CheckboxGroupProps } from './types'
import type { CheckboxValue } from '../checkbox/types'

const props = withDefaults(defineProps<CheckboxGroupProps>(), { disabled: false })
const value = defineModel<CheckboxValue[]>('value', { default: () => [] })
const mergedDisabled = computed(() => props.disabled === true)

function toggle(item: CheckboxValue, checked: boolean) {
  const next = value.value.filter(entry => entry !== item)
  if (checked) next.push(item)
  value.value = next
}

provide('fmp-ui-checkbox-group', { value, disabled: mergedDisabled, toggle })
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-checkbox-group { color: var(--fmp-ui-text-color, rgb(51, 54, 57)); }
</style>
