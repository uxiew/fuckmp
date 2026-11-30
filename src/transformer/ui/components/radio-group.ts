import type { InlineUiComponent } from '../contract.js'

export const radioGroup = {
  kind: 'inline',
  props: {
    modelValue: { type: 'string' }
  },
  events: { 'update:modelValue': 'change', change: 'change' },
  root: {
    tag: 'radio-group',
    map: [{ prop: 'modelValue', to: 'attr', name: 'value' }],
    children: [{ slot: 'default' }]
  }
} satisfies InlineUiComponent
