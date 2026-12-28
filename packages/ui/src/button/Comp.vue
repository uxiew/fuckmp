<template fmp-mode="native">
  <button class="fmp-ui-button" :class="[
    'fmp-ui-button--' + props.type,
    'fmp-ui-button--' + props.size,
    {
      'fmp-ui-button--round': props.round,
      'fmp-ui-button--circle': props.circle,
      'fmp-ui-button--dashed': props.dashed,
      'fmp-ui-button--ghost': props.ghost,
      'fmp-ui-button--text': props.text,
      'fmp-ui-button--block': props.block,
      'fmp-ui-button--disabled': props.disabled,
      'fmp-ui-button--loading': props.loading
    }
  ]" :disabled="props.disabled" :hover-class="props.disabled || props.loading ? 'none' : 'fmp-ui-button--pressed'"
    @tap="handleClick">
    <view v-if="props.loading" class="fmp-ui-button__spinner" />
    <slot v-else name="icon" />
    <slot />
  </button>
</template>

<script setup lang="ts">
import type { ButtonProps } from './types'

const props = withDefaults(defineProps<ButtonProps>(), {
  type: 'default', size: 'medium', round: false, circle: false, dashed: false,
  ghost: false, text: false, block: false, disabled: false, loading: false
})
const emit = defineEmits<{ click: [event: unknown] }>()

function handleClick(event: unknown) {
  if (!props.disabled && !props.loading) emit('click', event)
}
</script>

<style scoped fmp-css-vars="preserve">
.fmp-ui-button {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  column-gap: 6px;
  box-sizing: border-box;
  white-space: nowrap;
  margin: 0;
  padding: 0 14px;
  height: 34px;
  line-height: 1;
  border: 1px solid var(--fmp-ui-border-color, rgb(224, 224, 230));
  border-radius: var(--fmp-ui-radius, 3px);
  background: transparent;
  color: var(--fmp-ui-text-color, rgb(51, 54, 57));
  font-size: 14px;
  font-weight: 400;
}
.fmp-ui-button::after { border: 0; }
.fmp-ui-button--tiny { height: 22px; padding: 0 6px; font-size: 12px; border-radius: var(--fmp-ui-radius-small, 2px); }
.fmp-ui-button--small { height: 28px; padding: 0 10px; font-size: 14px; }
.fmp-ui-button--large { height: 40px; padding: 0 18px; font-size: 15px; }
.fmp-ui-button--round { border-radius: 17px; padding: 0 18px; }
.fmp-ui-button--tiny.fmp-ui-button--round { border-radius: 11px; padding: 0 10px; }
.fmp-ui-button--small.fmp-ui-button--round { border-radius: 14px; padding: 0 14px; }
.fmp-ui-button--large.fmp-ui-button--round { border-radius: 20px; padding: 0 22px; }
.fmp-ui-button--circle { width: 34px; padding: 0; border-radius: 50%; }
.fmp-ui-button--tiny.fmp-ui-button--circle { width: 22px; }
.fmp-ui-button--small.fmp-ui-button--circle { width: 28px; }
.fmp-ui-button--large.fmp-ui-button--circle { width: 40px; }
.fmp-ui-button--block { display: flex; width: 100%; }
.fmp-ui-button--primary {
  background: var(--fmp-ui-primary-color, #18a058);
  border-color: var(--fmp-ui-primary-color, #18a058);
  color: var(--fmp-ui-on-primary, #fff);
}
.fmp-ui-button--info {
  background: var(--fmp-ui-info-color, #2080f0);
  border-color: var(--fmp-ui-info-color, #2080f0);
  color: #fff;
}
.fmp-ui-button--success {
  background: var(--fmp-ui-success-color, #18a058);
  border-color: var(--fmp-ui-success-color, #18a058);
  color: #fff;
}
.fmp-ui-button--warning {
  background: var(--fmp-ui-warning-color, #f0a020);
  border-color: var(--fmp-ui-warning-color, #f0a020);
  color: #fff;
}
.fmp-ui-button--error {
  background: var(--fmp-ui-error-color, #d03050);
  border-color: var(--fmp-ui-error-color, #d03050);
  color: #fff;
}
.fmp-ui-button--tertiary {
  background: var(--fmp-ui-tertiary-color, rgba(46, 51, 56, 0.05));
  border-color: transparent;
}
.fmp-ui-button--ghost,
.fmp-ui-button--dashed,
.fmp-ui-button--text {
  background: transparent;
}
.fmp-ui-button--dashed { border-style: dashed; }
.fmp-ui-button--text { border-color: transparent; padding-left: 0; padding-right: 0; height: auto; }
.fmp-ui-button--ghost.fmp-ui-button--primary,
.fmp-ui-button--dashed.fmp-ui-button--primary,
.fmp-ui-button--text.fmp-ui-button--primary { color: var(--fmp-ui-primary-color, #18a058); }
.fmp-ui-button--ghost.fmp-ui-button--info,
.fmp-ui-button--dashed.fmp-ui-button--info,
.fmp-ui-button--text.fmp-ui-button--info { color: var(--fmp-ui-info-color, #2080f0); }
.fmp-ui-button--ghost.fmp-ui-button--success,
.fmp-ui-button--dashed.fmp-ui-button--success,
.fmp-ui-button--text.fmp-ui-button--success { color: var(--fmp-ui-success-color, #18a058); }
.fmp-ui-button--ghost.fmp-ui-button--warning,
.fmp-ui-button--dashed.fmp-ui-button--warning,
.fmp-ui-button--text.fmp-ui-button--warning { color: var(--fmp-ui-warning-color, #f0a020); }
.fmp-ui-button--ghost.fmp-ui-button--error,
.fmp-ui-button--dashed.fmp-ui-button--error,
.fmp-ui-button--text.fmp-ui-button--error { color: var(--fmp-ui-error-color, #d03050); }
.fmp-ui-button--ghost.fmp-ui-button--primary,
.fmp-ui-button--dashed.fmp-ui-button--primary { border-color: var(--fmp-ui-primary-color, #18a058); }
.fmp-ui-button--ghost.fmp-ui-button--info,
.fmp-ui-button--dashed.fmp-ui-button--info { border-color: var(--fmp-ui-info-color, #2080f0); }
.fmp-ui-button--ghost.fmp-ui-button--success,
.fmp-ui-button--dashed.fmp-ui-button--success { border-color: var(--fmp-ui-success-color, #18a058); }
.fmp-ui-button--ghost.fmp-ui-button--warning,
.fmp-ui-button--dashed.fmp-ui-button--warning { border-color: var(--fmp-ui-warning-color, #f0a020); }
.fmp-ui-button--ghost.fmp-ui-button--error,
.fmp-ui-button--dashed.fmp-ui-button--error { border-color: var(--fmp-ui-error-color, #d03050); }
.fmp-ui-button--pressed { opacity: 0.82; }
.fmp-ui-button--disabled,
.fmp-ui-button--loading { opacity: 0.5; }
.fmp-ui-button__spinner {
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: fmp-ui-button-spin 0.8s linear infinite;
}
@keyframes fmp-ui-button-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
