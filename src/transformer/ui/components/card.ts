import type { InlineUiComponent } from '../contract.js'
import { UI_DISPLAY_BORDER } from '../theme.js'

const sizes = { small: 24, medium: 32, large: 40, huge: 48 }

export const card = {
  kind: 'inline',
  props: {
    title: { type: 'string' },
    bordered: { type: 'boolean', default: true },
    size: { type: 'string', values: Object.keys(sizes), default: 'medium' }
  },
  root: {
    tag: 'view',
    className: 'fmp-ui-card',
    map: [
      { prop: 'bordered', to: 'class', values: { true: 'fmp-ui-card-bordered' } },
      { prop: 'size', to: 'class', values: Object.fromEntries(Object.keys(sizes).map(size => [size, `fmp-ui-card-${size}`])) }
    ],
    children: [
      { tag: 'view', className: 'fmp-ui-card-header', whenSlot: { name: 'header' }, children: [{ slot: 'header' }] },
      {
        tag: 'view',
        className: 'fmp-ui-card-header',
        whenSlot: { name: 'header', not: true },
        when: { prop: 'title' },
        text: 'title'
      },
      { tag: 'view', className: 'fmp-ui-card-body', whenSlot: { name: 'default' }, children: [{ slot: 'default' }] },
      { tag: 'view', className: 'fmp-ui-card-footer', whenSlot: { name: 'footer' }, children: [{ slot: 'footer' }] }
    ]
  },
  wxss: `.fmp-ui-card { box-sizing: border-box; min-width: 0; border-radius: 6rpx; background: #fff; }
.fmp-ui-card-bordered { border: 1px solid ${UI_DISPLAY_BORDER}; }
.fmp-ui-card-header { font-weight: 600; font-size: 32rpx; }
.fmp-ui-card-body + .fmp-ui-card-footer, .fmp-ui-card-header + .fmp-ui-card-body, .fmp-ui-card-header + .fmp-ui-card-footer { margin-top: 16rpx; }
${Object.entries(sizes).map(([size, padding]) => `.fmp-ui-card-${size} { padding: ${padding}rpx; }`).join('\n')}`
} satisfies InlineUiComponent
