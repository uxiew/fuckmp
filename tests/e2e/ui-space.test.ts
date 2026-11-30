import { expect } from 'vitest'
import { testInlineLayout } from '../helpers/ui-layout-project.js'

testInlineLayout('Space', 'space',
  ':direction="row.direction" :align="row.align" justify="space-around" :wrap="row.wrap" size="large" :gap="[18, 10]"',
  ':size="pick()"', (wxml, wxss) => {
    expect(wxml).toContain("row.direction === 'vertical' ? 'fmp-ui-space-vertical'")
    expect(wxml).toContain("row.align === 'center' ? 'fmp-ui-space-align-center'")
    expect(wxml).toContain("row.wrap === false ? 'fmp-ui-space-nowrap'")
    expect(wxml).toContain('fmp-ui-space-justify-space-around')
    expect(wxml).toContain('--fmp-ui-half-gap-x:9rpx;--fmp-ui-half-gap-y:5rpx;')
    expect(wxml).toContain('--fmp-ui-half-gap-x:6rpx;--fmp-ui-half-gap-y:4rpx;')
    expect(wxml).toContain('--fmp-ui-half-gap-x:5rpx;--fmp-ui-half-gap-y:5rpx;')
    expect(wxml).toContain('--fmp-ui-half-gap-x:4rpx;--fmp-ui-half-gap-y:2rpx;')
    expect(wxml).toContain('--fmp-ui-half-gap-x:8rpx;--fmp-ui-half-gap-y:6rpx;')
    expect(wxss).toContain('.fmp-ui-space-item { margin: var(--fmp-ui-half-gap-y) var(--fmp-ui-half-gap-x); }')
    expect(wxml).toContain('<text class="fmp-ui-space-item">{{row.id}}</text>')
    expect(wxss).not.toMatch(/(?:^|[;{])\s*gap:/m)
  }, tag => `<${tag} size="10" /><${tag} size="small" /><${tag} size="large" />`)
