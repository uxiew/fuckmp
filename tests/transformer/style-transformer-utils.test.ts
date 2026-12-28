import { describe, expect, it } from 'vitest'
import {
  addScopedStyles,
  countStyleRules,
  generateStyleScopeId,
  minifyCSS,
  transformStyleUnits
} from '@/transformer/style-transformer-utils.js'

describe('style-transformer utils', () => {
  it('转换 web 单位为小程序 rpx 单位', () => {
    const css = [
      '.box {',
      '  width: 10px;',
      '  font-size: 1rem;',
      '  border-width: 0.125em;',
      '  min-height: 50vh;',
      '  max-width: 80vw;',
      '}'
    ].join('\n')

    expect(transformStyleUnits(css)).toContain('width: 20rpx')
    expect(transformStyleUnits(css)).toContain('font-size: 32rpx')
    expect(transformStyleUnits(css)).toContain('border-width: 4rpx')
    expect(transformStyleUnits(css)).toContain('min-height: 667rpx')
    expect(transformStyleUnits(css)).toContain('max-width: 600rpx')
  })

  it('为多选择器添加 scoped 属性', () => {
    expect(addScopedStyles('.a, .b > .c {\n  color: red;\n}', 'abc123')).toBe(
      '.a[data-v-abc123], .b > .c[data-v-abc123] {\n  color: red;\n}'
    )
  })

  it('保留 :host，即使前面有注释', () => {
    expect(addScopedStyles(':host { display: block; width: 100%; }', 'abc123'))
      .toBe(':host { display: block; width: 100%; }')
    expect(addScopedStyles('/* fill parent */\n:host { width: 100%; }', 'abc123'))
      .toBe('/* fill parent */\n:host { width: 100%; }')
    expect(addScopedStyles(':host(.wide) { width: 100%; }', 'abc123'))
      .toBe(':host(.wide) { width: 100%; }')
  })

  it('为带尾随伪类和伪元素的选择器添加 scoped 属性时不破坏伪类参数', () => {
    const css = [
      '.item:nth-child(2n) { color: red; }',
      '.btn::after { content: ""; }',
      '.card > a:before { height: 0; }'
    ].join('\n')

    const result = addScopedStyles(css, 'abc123')

    expect(result).toContain('.item[data-v-abc123]:nth-child(2n)')
    expect(result).toContain('.btn[data-v-abc123]::after')
    expect(result).toContain('.card > a[data-v-abc123]:before')
    expect(result).not.toContain('nth-child(2n[data-v-abc123]')
  })

  it('压缩 CSS 并移除注释和多余空白', () => {
    const css = `
      /* comment */
      .a {
        color : red ;
      }
      .b, .c {
        padding : 10rpx ;
      }
    `

    expect(minifyCSS(css)).toBe('.a{color:red;}.b,.c{padding:10rpx;}')
  })

  it('生成稳定 scopeId 并统计规则数量', () => {
    expect(generateStyleScopeId('components/Card.vue')).toMatch(/^[a-z0-9]{6}$/)
    expect(generateStyleScopeId('components/Card.vue')).toBe(generateStyleScopeId('components/Card.vue'))
    expect(countStyleRules('.a { color: red; }\n.b { color: blue; }')).toBe(2)
    expect(countStyleRules('')).toBe(0)
  })
})
