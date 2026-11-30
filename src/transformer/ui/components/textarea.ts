import type { InlineUiComponent } from '../contract.js'

export const textarea = {
  kind: 'inline',
  props: {
    modelValue: { type: 'string' },
    type: { type: 'string', values: ['text'] },
    placeholder: { type: 'string' },
    maxlength: { type: 'number', min: -1, integer: true },
    disabled: { type: 'boolean' },
    password: { type: 'boolean', unsupported: true }
  },
  events: { 'update:modelValue': 'input', input: 'input', confirm: 'confirm', focus: 'focus', blur: 'blur' },
  root: {
    tag: 'textarea',
    map: [
      { prop: 'modelValue', to: 'attr', name: 'value' },
      { prop: 'placeholder', to: 'attr', name: 'placeholder' },
      { prop: 'maxlength', to: 'attr', name: 'maxlength' },
      { prop: 'disabled', to: 'attr', name: 'disabled' }
    ]
  }
} satisfies InlineUiComponent
