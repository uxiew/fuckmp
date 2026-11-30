import type { InlineUiComponent, UiMapping, UiNode, UiProp } from './contract.js'
import { UI_SPACING_PRESETS } from './theme.js'

const align = ['start', 'center', 'end', 'stretch', 'baseline', 'flex-start', 'flex-end']
const justify = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly', 'flex-start', 'flex-end']

export const spacing = { type: 'spacing', presets: UI_SPACING_PRESETS } satisfies UiProp

export const flexProps = {
  align: { type: 'string', values: align },
  justify: { type: 'string', values: justify },
  wrap: { type: 'boolean', default: true }
} satisfies Record<string, UiProp>

export function flexRoot(className: string, direction: UiMapping, fallbackProp?: string): UiNode {
  const fallback = fallbackProp ? { fallbackProp } : {}
  return {
    tag: 'view',
    className,
    children: [{
      tag: 'view',
      className: `${className}-items`,
      map: [
        direction,
        { prop: 'align', to: 'class', values: variants(className, 'align', align) },
        { prop: 'justify', to: 'class', values: variants(className, 'justify', justify) },
        { prop: 'wrap', to: 'class', values: { false: `${className}-nowrap` } },
        { prop: 'gap', ...fallback, to: 'style', name: '--fmp-ui-half-gap-x', axis: 0, divide: 2, unit: 'rpx' },
        { prop: 'gap', ...fallback, to: 'style', name: '--fmp-ui-half-gap-y', axis: 1, divide: 2, unit: 'rpx' }
      ],
      children: [{ slot: 'default', itemClass: `${className}-item` }]
    }]
  }
}

export function flexWxss(className: string): string {
  return `.${className} { display: flex; min-width: 0; }
.${className}-items { display: flex; flex: 1 1 auto; flex-wrap: wrap; min-width: 0; margin: calc(0rpx - var(--fmp-ui-half-gap-y)) calc(0rpx - var(--fmp-ui-half-gap-x)); }
.${className}-item { margin: var(--fmp-ui-half-gap-y) var(--fmp-ui-half-gap-x); }
.${className}-vertical { flex-direction: column; }
.${className}-nowrap { flex-wrap: nowrap; }
${align.map(value => `.${className}-align-${value} { align-items: ${flexValue(value)}; }`).join('\n')}
${justify.map(value => `.${className}-justify-${value} { justify-content: ${flexValue(value)}; }`).join('\n')}`
}

function variants(className: string, name: string, values: readonly string[]): Record<string, string> {
  return Object.fromEntries(values.map(value => [value, `${className}-${name}-${value}`]))
}

function flexValue(value: string): string {
  return value === 'start' || value === 'end' ? `flex-${value}` : value
}

export function layoutRegion(className: string, rootCss: string, bodyCss?: string): Omit<InlineUiComponent, 'kind'> {
  const slot = { slot: 'default' }
  const children = bodyCss ? [{ tag: 'view', className: `${className}-body`, children: [slot] }] : [slot]
  return {
    props: {
      scroll: { type: 'boolean', default: false },
      height: { type: 'length' }
    },
    root: {
      tag: 'view',
      className,
      map: [{ prop: 'height', to: 'style', name: 'height', unit: 'rpx' }],
      children: [
        {
          tag: 'scroll-view',
          className: `${className}-scroll`,
          attrs: { 'scroll-y': '{{true}}' },
          when: { prop: 'scroll' },
          children
        },
        { tag: 'block', when: { prop: 'scroll', not: true }, children }
      ]
    },
    wxss: `.${className} { box-sizing: border-box; min-width: 0; min-height: 0; ${rootCss} }
.${className}-scroll { width: 100%; height: 100%; }${bodyCss ? `\n.${className}-body { ${bodyCss} }` : ''}`
  }
}
