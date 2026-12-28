<template fmp-mode="native">
  <view v-if="visible" class="fmp-ui-alert" :class="[
    'fmp-ui-alert--' + props.type,
    { 'fmp-ui-alert--borderless': !props.bordered }
  ]">
    <view v-if="props.showIcon" class="fmp-ui-alert__icon">
      <slot name="icon"><text class="fmp-ui-alert__glyph">{{ glyph }}</text></slot>
    </view>
    <view class="fmp-ui-alert__body">
      <text v-if="props.title" class="fmp-ui-alert__title">{{ props.title }}</text>
      <view class="fmp-ui-alert__content"><slot /></view>
    </view>
    <text v-if="props.closable" class="fmp-ui-alert__close" @tap="onClose">×</text>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AlertProps } from './types'

const props = withDefaults(defineProps<AlertProps>(), {
  title: '', type: 'default', closable: false, bordered: true, showIcon: true
})
const emit = defineEmits<{ close: [] }>()
const visible = ref(true)
const glyph = computed(() => ({ default: 'i', info: 'i', success: '✓', warning: '!', error: '×' }[props.type]))

function onClose() {
  visible.value = false
  emit('close')
}
</script>

<style scoped fmp-css-vars="preserve">
:host { display: block; width: 100%; }
.fmp-ui-alert {
  width: 100%;
  display: flex;
  align-items: flex-start;
  box-sizing: border-box;
  padding: 13px 16px;
  border: 1px solid transparent;
  border-radius: var(--fmp-ui-radius, 3px);
  background: rgb(250, 250, 252);
  color: var(--fmp-ui-text-color, rgb(51, 54, 57));
}
.fmp-ui-alert--info { background: rgba(32, 128, 240, 0.08); border-color: rgba(32, 128, 240, 0.25); }
.fmp-ui-alert--success { background: rgba(24, 160, 88, 0.08); border-color: rgba(24, 160, 88, 0.25); }
.fmp-ui-alert--warning { background: rgba(240, 160, 32, 0.08); border-color: rgba(240, 160, 32, 0.33); }
.fmp-ui-alert--error { background: rgba(208, 48, 80, 0.08); border-color: rgba(208, 48, 80, 0.25); }
.fmp-ui-alert--borderless { border-color: transparent; }
.fmp-ui-alert__icon { margin-right: 8px; }
.fmp-ui-alert__glyph {
  display: block;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgb(118, 124, 130);
  color: #fff;
  font-size: 12px;
  line-height: 18px;
  text-align: center;
}
.fmp-ui-alert--info .fmp-ui-alert__glyph { background: #2080f0; }
.fmp-ui-alert--success .fmp-ui-alert__glyph { background: #18a058; }
.fmp-ui-alert--warning .fmp-ui-alert__glyph { background: #f0a020; }
.fmp-ui-alert--error .fmp-ui-alert__glyph { background: #d03050; }
.fmp-ui-alert__body { flex: 1; }
.fmp-ui-alert__title { display: block; margin-bottom: 4px; font-weight: 500; color: rgb(31, 34, 37); }
.fmp-ui-alert__content { font-size: 14px; line-height: 1.6; }
.fmp-ui-alert__close { margin-left: 8px; color: rgb(118, 124, 130); font-size: 16px; }
</style>
