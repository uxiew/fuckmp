<template fmp-mode="native">
  <view class="fmp-ui-checkbox-group"><slot /></view>
</template>

<script setup lang="ts">
import { computed, provide } from 'vue'
import type { CheckboxGroupProps } from './types'

const props = withDefaults(defineProps<CheckboxGroupProps>(), { disabled: false })
const value = defineModel<string[]>('value', { default: () => [] })
const mergedDisabled = computed(() => props.disabled === true)

function toggle(item: string, checked: boolean) {
  const next = value.value.filter(entry => entry !== item)
  if (checked) next.push(item)
  value.value = next
}

provide('fmp-ui-checkbox-group', { value, disabled: mergedDisabled, toggle })
</script>

<style scoped>
.fmp-ui-checkbox-group { color: var(--fmp-ui-text-color, #182032); }
</style>
