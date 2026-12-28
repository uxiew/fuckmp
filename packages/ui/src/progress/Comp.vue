<template fmp-mode="native">
  <view class="fmp-ui-progress" :class="'fmp-ui-progress--' + props.status">
    <view class="fmp-ui-progress__rail" :style="{ height: props.height + 'px', borderRadius: props.height / 2 + 'px' }">
      <view class="fmp-ui-progress__fill" :style="{ width: clamped + '%', borderRadius: props.height / 2 + 'px' }" />
    </view>
    <text v-if="props.showIndicator" class="fmp-ui-progress__text">{{ clamped }}%</text>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ProgressProps } from './types'

const props = withDefaults(defineProps<ProgressProps>(), {
  percentage: 0, status: 'default', showIndicator: true, height: 8
})
const clamped = computed(() => Math.max(0, Math.min(100, Number(props.percentage) || 0)))
</script>

<style scoped fmp-css-vars="preserve">
/* 自定义组件默认按内容收缩。竖向 Space 又是 flex-start，不写满宽的话轨道会被挤成 0，只剩百分比文字。 */
:host { display: block; width: 100%; }
.fmp-ui-progress { display: flex; align-items: center; column-gap: 8px; width: 100%; }
.fmp-ui-progress__rail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  background: rgb(235, 235, 235);
}
.fmp-ui-progress__fill {
  height: 100%;
  background: var(--fmp-ui-info-color, #2080f0);
}
.fmp-ui-progress--info .fmp-ui-progress__fill { background: var(--fmp-ui-info-color, #2080f0); }
.fmp-ui-progress--success .fmp-ui-progress__fill { background: var(--fmp-ui-success-color, #18a058); }
.fmp-ui-progress--warning .fmp-ui-progress__fill { background: var(--fmp-ui-warning-color, #f0a020); }
.fmp-ui-progress--error .fmp-ui-progress__fill { background: var(--fmp-ui-error-color, #d03050); }
.fmp-ui-progress__text { min-width: 36px; color: rgb(51, 54, 57); font-size: 14px; }
</style>
