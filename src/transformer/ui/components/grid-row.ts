import type { InlineUiComponent } from '../contract.js'

const align = ['start', 'center', 'end', 'stretch', 'baseline']
const justify = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly']

export const gridRow = {
  kind: 'inline',
  props: {
    gutter: { type: 'number', min: 0 },
    align: { type: 'string', values: align },
    justify: { type: 'string', values: justify },
    wrap: { type: 'boolean', default: true }
  },
  root: {
    tag: 'view',
    className: 'fmp-ui-grid-row',
    map: [
      { prop: 'gutter', to: 'style', name: '--fmp-ui-grid-half-gutter', divide: 2, unit: 'rpx' },
      { prop: 'align', to: 'class', values: variants('align', align) },
      { prop: 'justify', to: 'class', values: variants('justify', justify) },
      { prop: 'wrap', to: 'class', values: { false: 'fmp-ui-grid-row-nowrap' } }
    ],
    children: [{ slot: 'default' }]
  },
  wxss: `.fmp-ui-grid-row { --fmp-ui-grid-half-gutter: 0rpx; display: flex; flex-wrap: wrap; margin-left: calc(0rpx - var(--fmp-ui-grid-half-gutter)); margin-right: calc(0rpx - var(--fmp-ui-grid-half-gutter)); }
.fmp-ui-grid-row-nowrap { flex-wrap: nowrap; }
${align.map(value => `.fmp-ui-grid-row-align-${value} { align-items: ${flexValue(value)}; }`).join('\n')}
${justify.map(value => `.fmp-ui-grid-row-justify-${value} { justify-content: ${flexValue(value)}; }`).join('\n')}`
} satisfies InlineUiComponent

function variants(name: string, values: readonly string[]): Record<string, string> {
  return Object.fromEntries(values.map(value => [value, `fmp-ui-grid-row-${name}-${value}`]))
}

function flexValue(value: string): string {
  return value === 'start' || value === 'end' ? `flex-${value}` : value
}
