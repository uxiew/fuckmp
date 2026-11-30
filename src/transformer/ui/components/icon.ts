import type { InlineUiComponent } from '../contract.js'
import { UI_ICON_SIZE_PX } from '../theme.js'

export const icon = {
  kind: 'inline',
  props: {
    name: { type: 'string', default: 'info', values: ['success', 'success_no_circle', 'info', 'warn', 'waiting', 'cancel', 'download', 'search', 'clear'] },
    size: { type: 'number', min: 1, default: UI_ICON_SIZE_PX },
    color: { type: 'string' },
    src: { type: 'string' },
    label: { type: 'string' }
  },
  events: { click: 'tap' },
  root: {
    tag: 'view',
    className: 'fmp-ui-icon',
    map: [{ prop: 'label', to: 'attr', name: 'aria-label' }],
    children: [
      {
        tag: 'icon',
        when: { prop: 'src', not: true },
        map: [
          { prop: 'name', to: 'attr', name: 'type' },
          { prop: 'size', to: 'attr', name: 'size' },
          { prop: 'color', to: 'attr', name: 'color' }
        ]
      },
      {
        tag: 'image',
        when: { prop: 'src' },
        attrs: { mode: 'aspectFit' },
        map: [
          { prop: 'src', to: 'attr', name: 'src' },
          { prop: 'size', to: 'style', name: 'width', unit: 'px' },
          { prop: 'size', to: 'style', name: 'height', unit: 'px' }
        ]
      }
    ]
  },
  wxss: '.fmp-ui-icon { display: inline-flex; align-items: center; vertical-align: middle; }'
} satisfies InlineUiComponent
