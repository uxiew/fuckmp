import type { InlineUiComponent } from '../contract.js'
import { UI_DISPLAY_COLORS } from '../theme.js'

const types = ['default', ...Object.keys(UI_DISPLAY_COLORS)]

export const text = {
  kind: 'inline',
  props: {
    type: { type: 'string', values: types, default: 'default' },
    strong: { type: 'boolean' },
    size: { type: 'number', min: 1 },
    color: { type: 'string' },
    selectable: { type: 'boolean' },
    ellipsis: { type: 'boolean' }
  },
  root: {
    tag: 'text',
    className: 'fmp-ui-text',
    map: [
      { prop: 'type', to: 'class', values: Object.fromEntries(types.slice(1).map(type => [type, `fmp-ui-text-${type}`])) },
      { prop: 'strong', to: 'class', values: { true: 'fmp-ui-text-strong' } },
      { prop: 'size', to: 'style', name: 'font-size', unit: 'px' },
      { prop: 'color', to: 'style', name: 'color' },
      { prop: 'selectable', to: 'attr', name: 'user-select' },
      { prop: 'ellipsis', to: 'class', values: { true: 'fmp-ui-text-ellipsis' } }
    ],
    children: [{ slot: 'default' }]
  },
  wxss: `.fmp-ui-text { color: inherit; }
.fmp-ui-text-strong { font-weight: 600; }
.fmp-ui-text-ellipsis { display: inline-block; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; vertical-align: bottom; }
${Object.entries(UI_DISPLAY_COLORS).map(([type, { foreground }]) => `.fmp-ui-text-${type} { color: ${foreground}; }`).join('\n')}`
} satisfies InlineUiComponent
