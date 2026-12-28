<template fmp-mode="native">
  <view class="fmp-ui-radio-group"><slot /></view>
</template>

<script setup lang="ts">
import { computed, provide } from 'vue'
import type { RadioGroupProps } from './types'
import type { RadioValue } from '../radio/types'

const props = withDefaults(defineProps<RadioGroupProps>(), { disabled: false })
const value = defineModel<RadioValue | null>('value', { default: null })
const mergedDisabled = computed(() => props.disabled === true)

function select(item: RadioValue) {
  value.value = item
}

provide('fmp-ui-radio-group', { value, disabled: mergedDisabled, select })
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-radio-group { color: var(--fmp-ui-text-color, rgb(51, 54, 57)); }
</style>
