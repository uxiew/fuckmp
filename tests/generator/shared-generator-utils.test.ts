import { describe, expect, it } from 'vitest'
import {
  addScopeAttributes,
  generateScopeId,
  generateUsingComponents,
  kebabCase,
  removeCtxPrefixes
} from '@/generator/shared-generator-utils.js'

describe('shared generator utils', () => {
  it('移除 WXML 中的 _ctx 前缀但保留绑定语义', () => {
    const wxml = '<view bind:tap="_ctx.handleTap" wx:if="{{_ctx.visible}}" title="{{_ctx.title}}">{{_ctx.title}}</view>'

    expect(removeCtxPrefixes(wxml)).toBe(
      '<view bind:tap="handleTap" wx:if="{{visible}}" title="{{title}}">{{title}}</view>'
    )
  })

  it('为普通标签、自闭合标签与动态 class 标签注入 .fmp-scope-* 类名且不产生重复 class', () => {
    expect(addScopeAttributes('<view><image src="/a.png" /></view>', 'abc123')).toBe(
      '<view class="fmp-scope-abc123"><image src="/a.png" class="fmp-scope-abc123" /></view>'
    )
    expect(addScopeAttributes('<button class="{{cls}}">点我</button>', 'abc123')).toBe(
      '<button class="{{cls}} fmp-scope-abc123">点我</button>'
    )
    expect(
      addScopeAttributes('<button hover-class="none" placeholder-class="ph" class="btn">点我</button>', 'abc123')
    ).toBe(
      '<button hover-class="none" placeholder-class="ph" class="btn fmp-scope-abc123">点我</button>'
    )
  })

  it('不会重复添加相同 scoped 类名，且剥离内联组件内部 data-fmp-inline 标记', () => {
    expect(addScopeAttributes('<view class="card fmp-scope-abc123"></view>', 'abc123')).toBe(
      '<view class="card fmp-scope-abc123"></view>'
    )
    expect(addScopeAttributes('<view class="inner" data-fmp-inline=""></view>', 'abc123')).toBe(
      '<view class="inner"></view>'
    )
  })

  it('不会改写属性值、注释、插值或内联 WXS 中的标签文本', () => {
    const content = '<!-- <view /> -->{{ "<view />" }}<wxs module="util">var tag = "<view />"</wxs>'
    const attrs = " title='fmp-scope-fake <view />' wx:if=\"{{reserved > 0}}\""
    expect(addScopeAttributes(content + "<text" + attrs + ">已预订</text>", 'abc123'))
      .toBe(content + "<text" + attrs + " class=\"fmp-scope-abc123\">已预订</text>")
  })

  it('生成稳定 scope id', () => {
    expect(generateScopeId('src/pages/index.vue')).toBe(generateScopeId('src/pages/index.vue'))
    expect(generateScopeId('src/pages/index.vue')).not.toBe(generateScopeId('src/pages/about.vue'))
  })

  it('转换组件名为 kebab-case', () => {
    expect(kebabCase('UserCard')).toBe('user-card')
    expect(kebabCase('XMLViewer')).toBe('x-m-l-viewer')
  })

  it('生成 usingComponents 配置并移除 .vue 与相对路径前缀', () => {
    const components = new Map([
      ['UserCard', './components/UserCard.vue'],
      ['LoadingSpinner', '@/components/LoadingSpinner.vue']
    ])

    expect(generateUsingComponents(components, {
      debugLabel: '测试组件引用',
      errorLabel: '处理测试组件路径失败'
    })).toEqual({
      'user-card': 'components/UserCard',
      'loading-spinner': '@/components/LoadingSpinner'
    })
  })
})
