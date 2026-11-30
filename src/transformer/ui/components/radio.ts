import type { InlineUiComponent } from '../contract.js'

export const radio = {
  kind: 'inline',
  props: {
    value: { type: 'string' },
    checked: { type: 'boolean' },
    disabled: { type: 'boolean' },
    color: { type: 'string' }
  },
  root: {
    tag: 'radio',
    map: [
      { prop: 'value', to: 'attr', name: 'value' },
      { prop: 'checked', to: 'attr', name: 'checked' },
      { prop: 'disabled', to: 'attr', name: 'disabled' },
      { prop: 'color', to: 'attr', name: 'color' }
    ]
  }
} satisfies InlineUiComponent
