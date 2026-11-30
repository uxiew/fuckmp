import type { InlineUiComponent } from '../contract.js'

export const input = {
  kind: 'inline',
  props: {
    modelValue: { type: 'string' },
    type: { type: 'string', values: ['text', 'number', 'idcard', 'digit', 'safepwd', 'nickname'] },
    placeholder: { type: 'string' },
    maxlength: { type: 'number', min: -1, integer: true },
    disabled: { type: 'boolean' },
    password: { type: 'boolean' }
  },
  events: { 'update:modelValue': 'input', input: 'input', confirm: 'confirm', focus: 'focus', blur: 'blur' },
  root: {
    tag: 'input',
    map: [
      { prop: 'modelValue', to: 'attr', name: 'value' },
      { prop: 'type', to: 'attr', name: 'type' },
      { prop: 'placeholder', to: 'attr', name: 'placeholder' },
      { prop: 'maxlength', to: 'attr', name: 'maxlength' },
      { prop: 'disabled', to: 'attr', name: 'disabled' },
      { prop: 'password', to: 'attr', name: 'password' }
    ]
  }
} satisfies InlineUiComponent
