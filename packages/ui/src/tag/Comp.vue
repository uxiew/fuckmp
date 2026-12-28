<template fmp-mode="native">
  <view class="fmp-ui-tag" :class="[
    'fmp-ui-tag--' + props.type,
    'fmp-ui-tag--' + props.size,
    {
      'fmp-ui-tag--round': props.round,
      'fmp-ui-tag--borderless': !props.bordered,
      'fmp-ui-tag--disabled': props.disabled,
      'fmp-ui-tag--checked': props.checkable && checked
    }
  ]" @tap="onTap">
    <slot />
    <text v-if="props.closable" class="fmp-ui-tag__close" @tap.stop="onClose">×</text>
  </view>
</template>

<script setup lang="ts">
import type { TagProps } from './types'

const props = withDefaults(defineProps<TagProps>(), {
  type: 'default', size: 'medium', round: false, bordered: true, closable: false, disabled: false, checkable: false
})
const checked = defineModel<boolean>('checked', { default: false })
const emit = defineEmits<{ close: []; click: [] }>()

function onTap() {
  if (props.disabled) return
  if (props.checkable) checked.value = !checked.value
  emit('click')
}

function onClose() {
  if (props.disabled) return
  emit('close')
}
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-tag {
  display: inline-flex;
  align-items: center;
  column-gap: 4px;
  box-sizing: border-box;
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--fmp-ui-border-color, rgb(224, 224, 230));
  border-radius: var(--fmp-ui-radius, 3px);
  background: rgb(250, 250, 252);
  color: var(--fmp-ui-text-color, rgb(51, 54, 57));
  font-size: 14px;
}
.fmp-ui-tag--tiny { height: 16px; padding: 0 4px; font-size: 12px; border-radius: 2px; }
.fmp-ui-tag--small { height: 22px; padding: 0 6px; font-size: 12px; }
.fmp-ui-tag--large { height: 34px; padding: 0 10px; font-size: 15px; }
.fmp-ui-tag--round { border-radius: 14px; }
.fmp-ui-tag--borderless { border-color: transparent; }
.fmp-ui-tag--primary { color: #18a058; background: rgba(24, 160, 88, 0.1); border-color: rgba(24, 160, 88, 0.3); }
.fmp-ui-tag--info { color: #2080f0; background: rgba(32, 128, 240, 0.1); border-color: rgba(32, 128, 240, 0.3); }
.fmp-ui-tag--success { color: #18a058; background: rgba(24, 160, 88, 0.1); border-color: rgba(24, 160, 88, 0.3); }
.fmp-ui-tag--warning { color: #f0a020; background: rgba(240, 160, 32, 0.12); border-color: rgba(240, 160, 32, 0.35); }
.fmp-ui-tag--error { color: #d03050; background: rgba(208, 48, 80, 0.08); border-color: rgba(208, 48, 80, 0.23); }
.fmp-ui-tag--checked { background: var(--fmp-ui-primary-color, #18a058); border-color: var(--fmp-ui-primary-color, #18a058); color: #fff; }
.fmp-ui-tag--disabled { opacity: 0.5; }
.fmp-ui-tag__close { font-size: 14px; line-height: 1; opacity: 0.7; }
</style>
