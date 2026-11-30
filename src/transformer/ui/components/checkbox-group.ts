import type { InlineUiComponent } from '../contract.js'

export const checkboxGroup = {
  kind: 'inline',
  props: {
    modelValue: { type: 'string-array' }
  },
  events: { 'update:modelValue': 'change', change: 'change' },
  root: {
    tag: 'checkbox-group',
    map: [{ prop: 'modelValue', to: 'attr', name: 'value' }],
    children: [{ slot: 'default' }]
  }
} satisfies InlineUiComponent
