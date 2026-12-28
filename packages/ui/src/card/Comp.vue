<template fmp-mode="native">
  <view v-if="visible" class="fmp-ui-card" :class="[
    'fmp-ui-card--' + props.size,
    { 'fmp-ui-card--borderless': !props.bordered, 'fmp-ui-card--embedded': props.embedded }
  ]">
    <view v-if="props.title || props.closable" class="fmp-ui-card__header">
      <text class="fmp-ui-card__title">{{ props.title }}</text>
      <slot name="header-extra" />
      <text v-if="props.closable" class="fmp-ui-card__close" @tap="onClose">×</text>
    </view>
    <view class="fmp-ui-card__cover"><slot name="cover" /></view>
    <view class="fmp-ui-card__content"><slot /></view>
    <view class="fmp-ui-card__footer"><slot name="footer" /></view>
    <view class="fmp-ui-card__action"><slot name="action" /></view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { CardProps } from './types'

const props = withDefaults(defineProps<CardProps>(), {
  title: '', size: 'medium', bordered: true, embedded: false, closable: false
})
const emit = defineEmits<{ close: [] }>()
const visible = ref(true)

function onClose() {
  visible.value = false
  emit('close')
}
</script>

<style scoped fmp-css-vars="preserve">
:host { display: block; width: 100%; }
.fmp-ui-card {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid var(--fmp-ui-card-border, rgb(239, 239, 245));
  border-radius: var(--fmp-ui-radius, 3px);
  background: var(--fmp-ui-surface, #fff);
  color: var(--fmp-ui-text-color, rgb(51, 54, 57));
}
.fmp-ui-card--borderless { border-color: transparent; }
.fmp-ui-card--embedded { background: rgb(250, 250, 252); }
.fmp-ui-card__header {
  display: flex;
  align-items: center;
  padding: 19px 24px 0;
}
.fmp-ui-card--small .fmp-ui-card__header { padding: 12px 16px 0; }
.fmp-ui-card--large .fmp-ui-card__header { padding: 23px 28px 0; }
.fmp-ui-card--huge .fmp-ui-card__header { padding: 27px 32px 0; }
.fmp-ui-card__title { flex: 1; font-size: 18px; font-weight: 500; color: rgb(31, 34, 37); }
.fmp-ui-card--small .fmp-ui-card__title { font-size: 16px; }
.fmp-ui-card__close { padding-left: 8px; color: rgb(118, 124, 130); font-size: 18px; }
.fmp-ui-card__content { padding: 19px 24px 20px; font-size: 14px; line-height: 1.6; }
.fmp-ui-card--small .fmp-ui-card__content { padding: 12px 16px 16px; }
.fmp-ui-card--large .fmp-ui-card__content { padding: 23px 28px 24px; }
.fmp-ui-card--huge .fmp-ui-card__content { padding: 27px 32px 28px; }
.fmp-ui-card__footer,
.fmp-ui-card__action { padding: 0 24px 16px; }
</style>
