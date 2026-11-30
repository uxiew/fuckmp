<template fmp-mode="native">
  <view class="fmp-ui-checkbox" :class="{ 'fmp-ui-checkbox--checked': checked, 'fmp-ui-checkbox--disabled': disabled }"
    @tap="onTap">
    <text class="fmp-ui-checkbox__indicator">{{ checked ? '✓' : '○' }}</text>
    <text v-if="props.label" class="fmp-ui-checkbox__label">{{ props.label }}</text>
    <slot v-else />
  </view>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue'
import type { CheckboxProps } from './types'
import type { CheckboxGroupContext } from '../checkbox-group/types'

const props = withDefaults(defineProps<CheckboxProps>(), { label: '', disabled: false })
const group = inject<CheckboxGroupContext | null>('fmp-ui-checkbox-group', null)
const checked = computed(() => group ? group.value.value.includes(props.value) : false)
const disabled = computed(() => props.disabled || (group ? group.disabled.value : false))

function onTap() {
  if (group && !disabled.value) group.toggle(props.value, !checked.value)
}
</script>

<style scoped>
.fmp-ui-checkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  color: var(--fmp-ui-text-color, #182032);
}
.fmp-ui-checkbox--checked .fmp-ui-checkbox__indicator { color: var(--fmp-ui-primary-color, #2458c6); }
.fmp-ui-checkbox--disabled { opacity: .5; }
</style>
