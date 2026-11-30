import type { InlineUiComponent } from '../contract.js'

export const switchControl = {
  kind: 'inline',
  props: {
    modelValue: { type: 'boolean' },
    disabled: { type: 'boolean' },
    color: { type: 'string' }
  },
  events: { 'update:modelValue': 'change', change: 'change' },
  root: {
    tag: 'switch',
    map: [
      { prop: 'modelValue', to: 'attr', name: 'checked' },
      { prop: 'disabled', to: 'attr', name: 'disabled' },
      { prop: 'color', to: 'attr', name: 'color' }
    ]
  }
} satisfies InlineUiComponent
