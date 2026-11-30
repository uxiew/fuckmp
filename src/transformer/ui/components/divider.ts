import type { InlineUiComponent } from '../contract.js'
import { UI_DISPLAY_BORDER } from '../theme.js'

export const divider = {
  kind: 'inline',
  props: {
    vertical: { type: 'boolean' },
    dashed: { type: 'boolean' },
    titlePlacement: { type: 'string', values: ['left', 'center', 'right'], default: 'center' }
  },
  root: {
    tag: 'view',
    className: 'fmp-ui-divider',
    map: [
      { prop: 'vertical', to: 'class', values: { true: 'fmp-ui-divider-vertical' } },
      { prop: 'dashed', to: 'class', values: { true: 'fmp-ui-divider-dashed' } },
      { prop: 'titlePlacement', to: 'class', values: { left: 'fmp-ui-divider-left', right: 'fmp-ui-divider-right' } }
    ],
    children: [{
      tag: 'view',
      className: 'fmp-ui-divider-title',
      when: { prop: 'vertical', not: true },
      whenSlot: { name: 'default' },
      children: [{ slot: 'default' }]
    }]
  },
  wxss: `.fmp-ui-divider { display: flex; align-items: center; margin: 32rpx 0; }
.fmp-ui-divider::before, .fmp-ui-divider::after { content: ""; flex: 1 1 auto; border-top: 1px solid ${UI_DISPLAY_BORDER}; }
.fmp-ui-divider-dashed::before, .fmp-ui-divider-dashed::after { border-top-style: dashed; }
.fmp-ui-divider-left::before, .fmp-ui-divider-right::after { flex: 0 0 32rpx; }
.fmp-ui-divider-title { flex: 0 0 auto; padding: 0 16rpx; }
.fmp-ui-divider-vertical { display: inline-block; height: 1em; margin: 0 12rpx; border-left: 1px solid ${UI_DISPLAY_BORDER}; vertical-align: middle; }
.fmp-ui-divider-vertical::before, .fmp-ui-divider-vertical::after { display: none; }
.fmp-ui-divider-vertical.fmp-ui-divider-dashed { border-left-style: dashed; }`
} satisfies InlineUiComponent
