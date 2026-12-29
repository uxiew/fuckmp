import { describe, expect, it } from 'vitest'
import { createScriptTransformContext } from '@/transformer/script-transformer-utils.js'
import {
  applyDefineExposeMacro,
  applyDefineOptionsMacro,
  applyDefineSlotsVariable,
  applyInjectVariable,
  applyProvideInjectMacro,
  applyUseIdVariable,
  applyUseTemplateRefVariable,
  applyWatcherMacro
} from '@/transformer/script-native-boundary-utils.js'

describe('script-native-boundary-utils', () => {
  it('支持静态 defineOptions({ name }) 并合并后续不支持选项的降级 keys', () => {
    const context = createScriptTransformContext('components/card.vue', false)

    applyDefineExposeMacro({ arguments: [{ open: true }] }, context)
    applyDefineExposeMacro({ arguments: [{ close: true }] }, context)
    applyDefineOptionsMacro({ arguments: [{ name: 'Card' }] }, context)
    expect(context.defineOptions).toMatchObject({
      unsupported: false,
      keys: ['name'],
      name: 'Card'
    })

    applyDefineOptionsMacro({ arguments: [{ customOptions: true }] }, context)

    expect(context.expose).toMatchObject({
      unsupported: true,
      strategy: 'degraded',
      keys: ['open', 'close']
    })
    expect(context.defineOptions).toMatchObject({
      unsupported: true,
      strategy: 'degraded',
      keys: ['name', 'customOptions'],
      unsupportedKeys: ['customOptions']
    })
  })

  it('拒绝未映射的 watcher，保留 provide/inject 降级记录', () => {
    const context = createScriptTransformContext('pages/home.vue', true)

    expect(() => applyWatcherMacro({ name: 'watch', location: '3:1' }, context)).toThrow(/pages\/home\.vue:3: watch 无法等价映射/)
    expect(() => applyWatcherMacro({ name: 'onWatcherCleanup' }, context)).toThrow('onWatcherCleanup 无法等价映射')
    applyProvideInjectMacro({ name: 'provide', arguments: ['theme'] }, context)
    applyInjectVariable({ name: 'themeValue', init: { key: 'theme', variable: 'themeValue' } }, context)

    expect(context.provideInject?.apis).toEqual(['provide', 'inject'])
    expect(context.provideInject?.keys).toEqual(['theme'])
    expect(context.provideInject?.variables).toEqual(['themeValue'])
  })

  it('记录 useTemplateRef 变量与模板 key 的对应关系', () => {
    const context = createScriptTransformContext('components/card.vue', false)

    applyUseTemplateRefVariable({ name: 'panel', init: { ref: 'panelRef', variable: 'panel' } }, context)
    applyUseTemplateRefVariable({ name: 'button', init: { ref: 'buttonRef', variable: 'button' } }, context)

    expect(context.nativeTemplateRefBindings).toEqual(new Map([
      ['panel', { key: 'panelRef' }],
      ['button', { key: 'buttonRef' }]
    ]))
  })

  it('为组件 useId 写入 data 并追加 attached 初始化', () => {
    const context = createScriptTransformContext('components/card.vue', false)

    applyUseIdVariable({ name: 'fieldId', init: { variable: 'fieldId' } }, context)

    expect(context.useIds?.supported).toBe(true)
    expect(context.data.fieldId).toMatch(/^vue3wx-/)
    expect(context.lifecycle.attached).toContain('this.setData')
    expect(context.lifecycle.attached).toContain('fieldId')
  })

  it('擦除 defineSlots 为降级记录', () => {
    const context = createScriptTransformContext('components/card.vue', false)

    applyDefineSlotsVariable({ name: 'slots', init: { variable: 'slots' } }, context)

    expect(context.defineSlots).toMatchObject({
      unsupported: true,
      strategy: 'type-only-erased',
      variables: ['slots']
    })
  })
})
