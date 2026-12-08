<template fmp-mode="native">
  <view class="fmp-ui-input-frame" :class="{
    'fmp-ui-input-frame--focused': focused && !props.disabled,
    'fmp-ui-input-frame--with-clear': showClear
  }">
    <input class="fmp-ui-input" :value="value" :placeholder="props.placeholder"
      :disabled="props.disabled" :focus="focusRequested && !props.disabled"
      @input="onInput" @focus="onFocus" @blur="onBlur" />
    <button v-if="showClear" class="fmp-ui-input-clear" aria-label="清空输入"
      @touchstart.stop="onClearStart" @touchend.stop="clear" @touchcancel.stop="onClearCancel" @tap.stop="clear">
      <text class="fmp-ui-input-clear-icon">×</text>
    </button>
  </view>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { InputProps } from './types'

const props = withDefaults(defineProps<InputProps>(), { placeholder: '', disabled: false, clearable: false })
const value = defineModel<string>('value', { default: '' })
const emit = defineEmits<{ clear: [] }>()
const focused = ref(false)
const focusRequested = ref(false)
const clearing = ref(false)
const showClear = computed(() => props.clearable && !props.disabled && value.value !== '' && (focused.value || clearing.value))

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
.fmp-ui-input-frame {
  position: relative;
  border: 2px solid transparent;
  border-radius: var(--fmp-ui-input-focus-radius, 5px);
}
.fmp-ui-input-frame--focused {
  border-color: var(--fmp-ui-input-focus-ring, rgba(36, 88, 198, .16));
}
.fmp-ui-input-frame--focused .fmp-ui-input {
  border-color: var(--fmp-ui-input-focus-border, var(--fmp-ui-primary-color, #2458c6));
}
.fmp-ui-input {
  box-sizing: border-box;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--fmp-ui-border-color, #a7b1c2);
  border-radius: var(--fmp-ui-input-radius, 3px);
  color: var(--fmp-ui-text-color, #182032);
}
.fmp-ui-input-frame--with-clear .fmp-ui-input {
  padding-right: 44px;
}
.fmp-ui-input-clear {
  position: absolute;
  top: 50%;
  right: 2px;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  margin: 0;
  padding: 0;
  background: transparent;
}
.fmp-ui-input-clear::after {
  border: 0;
}
.fmp-ui-input-clear-icon {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #767676;
  color: #fff;
  font-size: 12px;
  line-height: 14px;
  text-align: center;
}
</style>
