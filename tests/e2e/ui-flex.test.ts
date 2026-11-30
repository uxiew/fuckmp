import { expect } from 'vitest'
import { testInlineLayout } from '../helpers/ui-layout-project.js'

testInlineLayout('Flex', 'flex',
  ':vertical="row.vertical" :gap="row.gap" align="end" :justify="row.justify" :wrap="false"',
  'gap="-2"', (wxml, wxss) => {
    expect(wxml).toContain("row.vertical === true ? 'fmp-ui-flex-vertical'")
    expect(wxml).toContain('fmp-ui-flex-align-end fmp-ui-flex-nowrap')
    expect(wxml).toContain("row.justify === 'space-between' ? 'fmp-ui-flex-justify-space-between'")
    expect(wxml).toContain("row.gap === 'small' ? 8")
    expect(wxml).toContain('row.gap === row.gap * 1 ? row.gap : row.gap[0]')
    expect(wxml).toContain('row.gap === row.gap * 1 ? row.gap : row.gap[1]')
    expect(wxml).toContain('--fmp-ui-half-gap-x:6rpx;--fmp-ui-half-gap-y:4rpx;')
    expect(wxss).toContain('.fmp-ui-flex-item { margin: var(--fmp-ui-half-gap-y) var(--fmp-ui-half-gap-x); }')
    expect(wxml).toContain('<text class="fmp-ui-flex-item">{{row.id}}</text>')
    expect(wxml).toMatch(/<view[^>]*wx:for-item="item"[^>]*class="fmp-ui-flex-item">/)
    expect(wxss).not.toMatch(/(?:^|[;{])\s*gap:/m)
  })
