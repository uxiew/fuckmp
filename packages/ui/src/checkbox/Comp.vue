<template fmp-mode="native">
  <view class="fmp-ui-checkbox" :class="[
    'fmp-ui-checkbox--' + props.size,
    {
      'fmp-ui-checkbox--checked': isChecked,
      'fmp-ui-checkbox--indeterminate': props.indeterminate && !isChecked,
      'fmp-ui-checkbox--disabled': isDisabled
    }
  ]" @tap="onTap">
    <view class="fmp-ui-checkbox__indicator">
      <view v-if="isChecked" class="fmp-ui-checkbox__mark" />
      <view v-else-if="props.indeterminate" class="fmp-ui-checkbox__dash" />
    </view>
    <text v-if="props.label" class="fmp-ui-checkbox__label">{{ props.label }}</text>
    <slot v-else />
  </view>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue'
import type { CheckboxProps } from './types'
import type { CheckboxGroupContext } from '../checkbox-group/types'

const props = withDefaults(defineProps<CheckboxProps>(), {
  label: '', disabled: false, indeterminate: false, size: 'medium'
})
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
  padding: 4px 0;
  color: var(--fmp-ui-text-color, rgb(51, 54, 57));
  font-size: 14px;
}
.fmp-ui-checkbox__indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  border: 1px solid var(--fmp-ui-border-color, rgb(224, 224, 230));
  border-radius: 2px;
  background: var(--fmp-ui-surface, #fff);
}
.fmp-ui-checkbox--small .fmp-ui-checkbox__indicator { width: 14px; height: 14px; }
.fmp-ui-checkbox--large .fmp-ui-checkbox__indicator { width: 18px; height: 18px; }
.fmp-ui-checkbox--checked .fmp-ui-checkbox__indicator,
.fmp-ui-checkbox--indeterminate .fmp-ui-checkbox__indicator {
  border-color: var(--fmp-ui-primary-color, #18a058);
  background: var(--fmp-ui-primary-color, #18a058);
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
.fmp-ui-checkbox__dash {
  width: 8px;
  height: 2px;
  background: var(--fmp-ui-on-primary, #fff);
}
.fmp-ui-checkbox--disabled { opacity: 0.5; }
.fmp-ui-checkbox--disabled .fmp-ui-checkbox__indicator {
  border-color: var(--fmp-ui-checkbox-disabled-border, rgb(224, 224, 230));
  background: var(--fmp-ui-checkbox-disabled-background, rgb(250, 250, 252));
}
.fmp-ui-checkbox--disabled.fmp-ui-checkbox--checked .fmp-ui-checkbox__indicator,
.fmp-ui-checkbox--disabled.fmp-ui-checkbox--indeterminate .fmp-ui-checkbox__indicator {
  background: var(--fmp-ui-checkbox-disabled-background, rgb(250, 250, 252));
  border-color: var(--fmp-ui-checkbox-disabled-border, rgb(224, 224, 230));
}
/* 禁用勾选如果还用白勾，浅灰底上几乎看不见。Naive 禁用勾是 textColorDisabled。 */
.fmp-ui-checkbox--disabled .fmp-ui-checkbox__mark {
  border-color: rgb(194, 194, 194);
}
.fmp-ui-checkbox--disabled .fmp-ui-checkbox__dash {
  background: rgb(194, 194, 194);
}
</style>
