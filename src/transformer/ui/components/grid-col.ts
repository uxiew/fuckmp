import type { InlineUiComponent } from '../contract.js'
import { UI_GRID_COLUMNS } from '../theme.js'

export const gridCol = {
  kind: 'inline',
  props: {
    span: { type: 'number', min: 1, max: UI_GRID_COLUMNS, integer: true, default: UI_GRID_COLUMNS },
    offset: { type: 'number', min: 0, max: UI_GRID_COLUMNS - 1, integer: true }
  },
  root: {
    tag: 'view',
    className: 'fmp-ui-grid-col',
    map: [
      { prop: 'span', to: 'style', name: 'flex-basis', multiply: 100, divide: UI_GRID_COLUMNS, unit: '%' },
      { prop: 'span', to: 'style', name: 'max-width', multiply: 100, divide: UI_GRID_COLUMNS, unit: '%' },
      { prop: 'offset', to: 'style', name: 'margin-left', multiply: 100, divide: UI_GRID_COLUMNS, unit: '%' }
    ],
    children: [{ slot: 'default' }]
  },
  wxss: '.fmp-ui-grid-col { box-sizing: border-box; min-width: 0; flex: 0 0 auto; padding-left: var(--fmp-ui-grid-half-gutter, 0rpx); padding-right: var(--fmp-ui-grid-half-gutter, 0rpx); }'
} satisfies InlineUiComponent
