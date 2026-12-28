<template fmp-mode="native">
  <view class="fmp-ui-badge">
    <slot />
    <view v-if="visible" class="fmp-ui-badge__sup" :class="[
      'fmp-ui-badge__sup--' + props.type,
      { 'fmp-ui-badge__sup--dot': props.dot }
    ]">
      <text v-if="!props.dot" class="fmp-ui-badge__text">{{ display }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { BadgeProps } from './types'

const props = withDefaults(defineProps<BadgeProps>(), {
  value: '', max: 99, dot: false, show: true, showZero: false, type: 'error'
})
const numeric = computed(() => typeof props.value === 'number' ? props.value : Number(props.value))
const display = computed(() => {
  if (typeof props.value === 'number' || (props.value !== '' && !Number.isNaN(numeric.value) && String(numeric.value) === String(props.value))) {
    return numeric.value > props.max ? props.max + '+' : String(numeric.value)
  }
  return String(props.value)
})
const visible = computed(() => {
  if (!props.show) return false
  if (props.dot) return true
  if (props.value === '' || props.value == null) return false
  if ((props.value === 0 || props.value === '0') && !props.showZero) return false
  return true
})
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-badge { position: relative; display: inline-flex; }
.fmp-ui-badge__sup {
  position: absolute;
  top: 0;
  right: 0;
  transform: translate(50%, -50%);
  min-width: 18px;
  height: 18px;
  padding: 0 6px;
  border-radius: 9px;
  background: var(--fmp-ui-error-color, #d03050);
  box-sizing: border-box;
}
.fmp-ui-badge__sup--dot { min-width: 8px; width: 8px; height: 8px; padding: 0; border-radius: 50%; }
.fmp-ui-badge__sup--success { background: var(--fmp-ui-success-color, #18a058); }
.fmp-ui-badge__sup--info { background: var(--fmp-ui-info-color, #2080f0); }
.fmp-ui-badge__sup--warning { background: var(--fmp-ui-warning-color, #f0a020); }
.fmp-ui-badge__sup--default { background: rgb(118, 124, 130); }
.fmp-ui-badge__text { color: #fff; font-size: 12px; line-height: 18px; text-align: center; }
</style>
