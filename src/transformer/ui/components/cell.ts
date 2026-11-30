import type { InlineUiComponent, UiNode } from '../contract.js'
import { UI_DISPLAY_BORDER } from '../theme.js'

const content = [
  { tag: 'view', className: 'fmp-ui-cell-leading', whenSlot: { name: 'leading' }, children: [{ slot: 'leading' }] },
  {
    tag: 'view',
    className: 'fmp-ui-cell-body',
    children: [
      { tag: 'view', className: 'fmp-ui-cell-title', when: { prop: 'title' }, text: 'title' },
      { tag: 'view', className: 'fmp-ui-cell-description', when: { prop: 'description' }, text: 'description' },
      { slot: 'default' }
    ]
  },
  { tag: 'view', className: 'fmp-ui-cell-trailing', whenSlot: { name: 'trailing' }, children: [{ slot: 'trailing' }] }
] satisfies UiNode[]

export const cell = {
  kind: 'inline',
  props: {
    title: { type: 'string' },
    description: { type: 'string' },
    bordered: { type: 'boolean', default: true },
    url: { type: 'string' },
    openType: { type: 'string', values: ['navigate', 'redirect', 'switchTab', 'reLaunch', 'navigateBack', 'exit'], default: 'navigate' },
    disabled: { type: 'boolean' }
  },
  root: {
    tag: 'view',
    className: 'fmp-ui-cell',
    map: [
      { prop: 'bordered', to: 'class', values: { true: 'fmp-ui-cell-bordered' } },
      { prop: 'disabled', to: 'class', values: { true: 'fmp-ui-cell-disabled' } }
    ],
    children: [
      {
        tag: 'view',
        className: 'fmp-ui-cell-content',
        when: { prop: 'disabled' },
        children: content
      },
      {
        tag: 'block',
        when: { prop: 'disabled', not: true },
        children: [
          {
            tag: 'navigator',
            className: 'fmp-ui-cell-content',
            when: { prop: 'url' },
            map: [
              { prop: 'url', to: 'attr', name: 'url' },
              { prop: 'openType', to: 'attr', name: 'open-type' }
            ],
            events: { tap: 'tap' },
            children: content
          },
          {
            tag: 'view',
            className: 'fmp-ui-cell-content',
            when: { prop: 'url', not: true },
            events: { tap: 'tap' },
            children: content
          }
        ]
      }
    ]
  },
  wxss: `.fmp-ui-cell-bordered { border-bottom: 1px solid ${UI_DISPLAY_BORDER}; }
.fmp-ui-cell-disabled { opacity: .5; }
.fmp-ui-cell-content { display: flex; align-items: center; padding: 20rpx 24rpx; }
.fmp-ui-cell-body { flex: 1; min-width: 0; }
.fmp-ui-cell-leading { margin-right: 16rpx; }
.fmp-ui-cell-trailing { margin-left: 16rpx; }
.fmp-ui-cell-title { font-size: 28rpx; }
.fmp-ui-cell-description { color: #767c82; font-size: 24rpx; }`
} satisfies InlineUiComponent
