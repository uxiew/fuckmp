<template fmp-mode="native">
  <view class="fmp-ui-input-frame" :class="[
    'fmp-ui-input-frame--' + props.size,
    {
      'fmp-ui-input-frame--focused': focused && !props.disabled,
      'fmp-ui-input-frame--with-clear': showClear,
      'fmp-ui-input-frame--round': props.round,
      'fmp-ui-input-frame--disabled': props.disabled,
      'fmp-ui-input-frame--textarea': props.type === 'textarea',
      'fmp-ui-input-frame--warning': props.status === 'warning',
      'fmp-ui-input-frame--error': props.status === 'error',
      'fmp-ui-input-frame--success': props.status === 'success'
    }
  ]">
    <view class="fmp-ui-input__prefix"><slot name="prefix" /></view>
    <textarea v-if="props.type === 'textarea'" class="fmp-ui-input fmp-ui-input--textarea"
      :value="value" :placeholder="props.placeholder" :disabled="props.disabled || props.readonly"
      :maxlength="props.maxlength" :focus="focusRequested && !props.disabled"
      @input="onInput" @focus="onFocus" @blur="onBlur" />
    <input v-else class="fmp-ui-input" :value="value" :placeholder="props.placeholder"
      :disabled="props.disabled || props.readonly" :password="props.type === 'password'"
      :maxlength="props.maxlength" :focus="focusRequested && !props.disabled"
      @input="onInput" @focus="onFocus" @blur="onBlur" />
    <view class="fmp-ui-input__suffix"><slot name="suffix" /></view>
    <button v-if="showClear" class="fmp-ui-input-clear" aria-label="清空输入"
      @touchstart.stop="onClearStart" @touchend.stop="clear" @touchcancel.stop="onClearCancel" @tap.stop="clear">
      <text class="fmp-ui-input-clear-icon">×</text>
    </button>
    <text v-if="props.showCount" class="fmp-ui-input__count">{{ countText }}</text>
  </view>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { InputProps } from './types'

const props = withDefaults(defineProps<InputProps>(), {
  placeholder: '', disabled: false, readonly: false, clearable: false, round: false,
  size: 'medium', type: 'text', maxlength: 140, showCount: false
})
const value = defineModel<string>('value', { default: '' })
const emit = defineEmits<{ clear: [] }>()
const focused = ref(false)
const focusRequested = ref(false)
const clearing = ref(false)
const showClear = computed(() => props.clearable && !props.disabled && !props.readonly && value.value !== '' && (focused.value || clearing.value))
const countText = computed(() => props.maxlength > 0 ? value.value.length + ' / ' + props.maxlength : String(value.value.length))

function clear() {
  if (!showClear.value) return
  clearing.value = false
  value.value = ''
  emit('clear')
  focusRequested.value = false
  nextTick(() => {
    if (!props.disabled) focusRequested.value = true
  })
}

function onClearStart() {
  if (showClear.value) clearing.value = true
}

function onClearCancel() {
  clearing.value = false
}

function onFocus() {
  if (!props.disabled) focused.value = true
}

function onBlur() {
  focused.value = false
  focusRequested.value = false
}

function onInput(event: Event | { detail: { value: string } }) {
  if ('detail' in event && typeof event.detail === 'object') {
    value.value = event.detail.value
  } else if ('target' in event) {
    const field = event.target as HTMLInputElement | null
    if (field) value.value = field.value
  }
}
</script>

<style scoped fmp-css-vars="preserve">
/* 自定义组件默认按内容收缩。竖向 Space 是 flex-start，输入框会缩成占位符那么宽，textarea 再叠上计数就会挤成一团。 */
:host { display: block; width: 100%; }
.fmp-ui-input-frame {
  position: relative;
  display: flex;
  flex-direction: row;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-height: 34px;
  padding: 0 12px;
  border: 1px solid var(--fmp-ui-border-color, rgb(224, 224, 230));
  border-radius: var(--fmp-ui-radius, 3px);
  background: var(--fmp-ui-surface, #fff);
}
.fmp-ui-input-frame--tiny { min-height: 22px; padding: 0 8px; }
.fmp-ui-input-frame--small { min-height: 28px; padding: 0 10px; }
.fmp-ui-input-frame--large { min-height: 40px; padding: 0 14px; }
.fmp-ui-input-frame--round { border-radius: 17px; }
.fmp-ui-input-frame--textarea { align-items: flex-start; padding-top: 6px; padding-bottom: 6px; }
.fmp-ui-input-frame--focused {
  border-color: var(--fmp-ui-input-focus-border, var(--fmp-ui-primary-color, #18a058));
  box-shadow: 0 0 0 2px var(--fmp-ui-input-focus-ring, rgba(24, 160, 88, 0.2));
}
.fmp-ui-input-frame--success { border-color: var(--fmp-ui-success-color, #18a058); }
.fmp-ui-input-frame--warning { border-color: var(--fmp-ui-warning-color, #f0a020); }
.fmp-ui-input-frame--error { border-color: var(--fmp-ui-error-color, #d03050); }
.fmp-ui-input-frame--disabled { background: rgb(250, 250, 252); opacity: 0.7; }
.fmp-ui-input {
  flex: 1;
  box-sizing: border-box;
  height: 32px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fmp-ui-text-color, rgb(51, 54, 57));
  font-size: 14px;
}
.fmp-ui-input-frame--tiny .fmp-ui-input { height: 20px; font-size: 12px; }
.fmp-ui-input-frame--small .fmp-ui-input { height: 26px; }
.fmp-ui-input-frame--large .fmp-ui-input { height: 38px; font-size: 15px; }
.fmp-ui-input--textarea { height: 72px; width: 100%; }
.fmp-ui-input-frame--with-clear { padding-right: 32px; }
.fmp-ui-input__prefix,
.fmp-ui-input__suffix { color: rgb(118, 124, 130); font-size: 14px; }
.fmp-ui-input-clear {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: 0;
  padding: 0;
  background: transparent;
}
.fmp-ui-input-clear::after { border: 0; }
.fmp-ui-input-clear-icon {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: rgba(194, 194, 194, 1);
  color: #fff;
  font-size: 12px;
  line-height: 16px;
  text-align: center;
}
.fmp-ui-input__count {
  position: absolute;
  right: 8px;
  bottom: 4px;
  color: rgb(118, 124, 130);
  font-size: 12px;
}
</style>
