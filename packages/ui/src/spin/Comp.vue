<template fmp-mode="native">
  <view class="fmp-ui-spin">
    <view class="fmp-ui-spin__content" :class="{ 'fmp-ui-spin__content--masked': props.show }"><slot /></view>
    <view v-if="props.show" class="fmp-ui-spin__body">
      <view class="fmp-ui-spin__icon" :class="'fmp-ui-spin__icon--' + props.size" />
      <text v-if="props.description" class="fmp-ui-spin__description">{{ props.description }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import type { SpinProps } from './types'

const props = withDefaults(defineProps<SpinProps>(), { show: true, size: 'medium', description: '' })
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-spin { position: relative; }
.fmp-ui-spin__content--masked { opacity: 0.5; }
.fmp-ui-spin__body {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
}
.fmp-ui-spin__icon {
  box-sizing: border-box;
  width: 28px;
  height: 28px;
  border: 3px solid rgba(24, 160, 88, 0.2);
  border-top-color: var(--fmp-ui-primary-color, #18a058);
  border-radius: 50%;
  animation: fmp-ui-spin 0.8s linear infinite;
}
.fmp-ui-spin__icon--small { width: 20px; height: 20px; border-width: 2px; }
.fmp-ui-spin__icon--large { width: 36px; height: 36px; }
.fmp-ui-spin__description { margin-top: 8px; color: var(--fmp-ui-primary-color, #18a058); font-size: 14px; }
@keyframes fmp-ui-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
