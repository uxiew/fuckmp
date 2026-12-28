<template fmp-mode="native">
  <view class="fmp-ui-switch" :class="[
    'fmp-ui-switch--' + props.size,
    {
      'fmp-ui-switch--checked': value,
      'fmp-ui-switch--disabled': props.disabled,
      'fmp-ui-switch--round': props.round,
      'fmp-ui-switch--loading': props.loading
    }
  ]" @tap="toggle">
    <view class="fmp-ui-switch__rail">
      <view class="fmp-ui-switch__button">
        <view v-if="props.loading" class="fmp-ui-switch__spinner" />
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import type { SwitchProps } from './types'

const props = withDefaults(defineProps<SwitchProps>(), {
  disabled: false, loading: false, round: true, size: 'medium'
})
const value = defineModel<boolean>('value', { default: false })

function toggle() {
  if (props.disabled || props.loading) return
  value.value = !value.value
}
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-switch { display: inline-flex; align-items: center; }
.fmp-ui-switch__rail {
  position: relative;
  box-sizing: border-box;
  width: 40px;
  height: 22px;
  border-radius: 3px;
  background: rgba(0, 0, 0, 0.14);
}
.fmp-ui-switch--round .fmp-ui-switch__rail { border-radius: 11px; }
.fmp-ui-switch--small .fmp-ui-switch__rail { width: 32px; height: 18px; }
.fmp-ui-switch--small.fmp-ui-switch--round .fmp-ui-switch__rail { border-radius: 9px; }
.fmp-ui-switch--large .fmp-ui-switch__rail { width: 48px; height: 26px; }
.fmp-ui-switch--large.fmp-ui-switch--round .fmp-ui-switch__rail { border-radius: 13px; }
.fmp-ui-switch--checked .fmp-ui-switch__rail { background: var(--fmp-ui-primary-color, #18a058); }
.fmp-ui-switch__button {
  position: absolute;
  top: 2px;
  left: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 3px;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}
.fmp-ui-switch--round .fmp-ui-switch__button { border-radius: 50%; }
.fmp-ui-switch--small .fmp-ui-switch__button { width: 14px; height: 14px; }
.fmp-ui-switch--large .fmp-ui-switch__button { width: 22px; height: 22px; }
.fmp-ui-switch--checked .fmp-ui-switch__button { left: 20px; }
.fmp-ui-switch--small.fmp-ui-switch--checked .fmp-ui-switch__button { left: 16px; }
.fmp-ui-switch--large.fmp-ui-switch--checked .fmp-ui-switch__button { left: 24px; }
.fmp-ui-switch--disabled { opacity: 0.5; }
.fmp-ui-switch__spinner {
  width: 10px;
  height: 10px;
  border: 2px solid var(--fmp-ui-primary-color, #18a058);
  border-right-color: transparent;
  border-radius: 50%;
  animation: fmp-ui-switch-spin 0.8s linear infinite;
}
@keyframes fmp-ui-switch-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
