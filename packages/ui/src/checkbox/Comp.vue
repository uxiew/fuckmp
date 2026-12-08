<template fmp-mode="native">
  <view class="fmp-ui-checkbox" :class="{ 'fmp-ui-checkbox--checked': isChecked, 'fmp-ui-checkbox--disabled': isDisabled }"
    @tap="onTap">
    <view class="fmp-ui-checkbox__indicator">
      <view v-if="isChecked" class="fmp-ui-checkbox__mark" />
    </view>
    <text v-if="props.label" class="fmp-ui-checkbox__label">{{ props.label }}</text>
    <slot v-else />
  </view>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue'
import type { CheckboxProps } from './types'
import type { CheckboxGroupContext } from '../checkbox-group/types'

const props = withDefaults(defineProps<CheckboxProps>(), { label: '', disabled: false })
const checked = defineModel<boolean>('checked', { default: false })
const group = inject<CheckboxGroupContext | null>('fmp-ui-checkbox-group', null)
const isChecked = computed(() => group ? props.value != null && group.value.value.includes(props.value) : checked.value)
const isDisabled = computed(() => props.disabled || (group ? group.disabled.value : false))

function onTap() {
  if (isDisabled.value) return
  if (group) {
    if (props.value != null) group.toggle(props.value, !isChecked.value)
  } else {
    checked.value = !checked.value
  }
}
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-checkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  color: var(--fmp-ui-text-color, #182032);
}
.fmp-ui-checkbox__indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  border: 1px solid var(--fmp-ui-border-color, #a7b1c2);
  border-radius: 2px;
  background: var(--fmp-ui-surface, #fff);
}
.fmp-ui-checkbox--checked .fmp-ui-checkbox__indicator {
  border-color: var(--fmp-ui-primary-color, #2458c6);
  background: var(--fmp-ui-primary-color, #2458c6);
}
.fmp-ui-checkbox__mark {
  box-sizing: border-box;
  width: 5px;
  height: 9px;
  margin-top: -2px;
  border: solid var(--fmp-ui-on-primary, #fff);
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.fmp-ui-checkbox--disabled .fmp-ui-checkbox__indicator {
  border-color: var(--fmp-ui-checkbox-disabled-border, #d8d8dc);
  background: var(--fmp-ui-checkbox-disabled-background, #fafafc);
}
.fmp-ui-checkbox--disabled .fmp-ui-checkbox__mark {
  border-color: var(--fmp-ui-checkbox-disabled-check, #c2c2c2);
}
.fmp-ui-checkbox--disabled .fmp-ui-checkbox__label { opacity: .5; }
</style>
