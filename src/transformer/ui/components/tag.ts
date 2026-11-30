import type { InlineUiComponent } from '../contract.js'
import { UI_DISPLAY_COLORS } from '../theme.js'

const colors = { default: { foreground: '#333639', background: '#f4f4f5' }, ...UI_DISPLAY_COLORS }
const sizes = { small: [22, 36, 12], medium: [24, 44, 16], large: [28, 52, 20] }

export const tag = {
  kind: 'inline',
  props: {
    type: { type: 'string', values: Object.keys(colors), default: 'default' },
    size: { type: 'string', values: Object.keys(sizes), default: 'medium' },
    round: { type: 'boolean' },
    bordered: { type: 'boolean', default: true },
    closable: { type: 'boolean' }
  },
  root: {
    tag: 'view',
    className: 'fmp-ui-tag',
    map: [
      { prop: 'type', to: 'class', values: Object.fromEntries(Object.keys(colors).map(type => [type, `fmp-ui-tag-${type}`])) },
      { prop: 'size', to: 'class', values: Object.fromEntries(Object.keys(sizes).map(size => [size, `fmp-ui-tag-${size}`])) },
      { prop: 'round', to: 'class', values: { true: 'fmp-ui-tag-round' } },
      { prop: 'bordered', to: 'class', values: { false: 'fmp-ui-tag-borderless' } }
    ],
    children: [
      { slot: 'default' },
      {
        tag: 'view',
        className: 'fmp-ui-tag-close',
        attrs: { 'aria-role': 'button', 'aria-label': '关闭' },
        events: { close: 'tap' },
        when: { prop: 'closable' }
      }
    ]
  },
  wxss: `.fmp-ui-tag { display: inline-flex; align-items: center; box-sizing: border-box; border: 1px solid currentColor; border-radius: 4rpx; vertical-align: middle; }
.fmp-ui-tag-round { border-radius: 999rpx; }
.fmp-ui-tag-borderless { border-color: transparent; }
.fmp-ui-tag-close { padding-left: 8rpx; }
.fmp-ui-tag-close::after { content: "×"; }
${Object.entries(sizes).map(([size, [font, height, padding]]) => `.fmp-ui-tag-${size} { font-size: ${font}rpx; min-height: ${height}rpx; padding: 0 ${padding}rpx; }`).join('\n')}
${Object.entries(colors).map(([type, { foreground, background }]) => `.fmp-ui-tag-${type} { color: ${foreground}; background-color: ${background}; }`).join('\n')}`
} satisfies InlineUiComponent
