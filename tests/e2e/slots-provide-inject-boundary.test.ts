/**
 * slots / provide / inject 在原生微信小程序目标下的边界测试。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'path'
import { runInNewContext } from 'node:vm'
import { parse } from '@babel/parser'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createTestFile, getTestDir, readTestFile, removeTestFile } from '../setup.js'

describe('slots / provide / inject 原生目标边界', () => {
  let compiler: Vue3MiniprogramCompiler
  let testFiles: string[] = []

  beforeEach(() => {
    compiler = new Vue3MiniprogramCompiler({
      input: getTestDir(),
      output: join(getTestDir(), 'output'),
      appId: 'test-app-id',
      features: {
        scriptSetup: true,
        typescript: true,
        scss: true,
        compositionApi: true,
        emits: true,
        slots: true,
        provide: false
      }
    })
  })

  afterEach(async () => {
    for (const file of testFiles) {
      await removeTestFile(file)
    }
    testFiles = []
  })

  it.each([
    ['带 script setup', '<script setup lang="ts">\ndefineProps<{ title?: string }>()\n</script>'],
    ['不带脚本', '']
  ])('应该把基础 slot 输出为微信原生多插槽组件配置（%s）', async (_, script) => {
    const componentContent = `<template>
  <view class="panel">
    <slot name="header" />
    <slot name="footer" />
    <slot />
  </view>
</template>

${script}`

    const componentPath = await createTestFile('components/NativeSlotPanel.vue', componentContent)
    testFiles.push('components/NativeSlotPanel.vue')

    await compiler.compileFile(componentPath)
    await compiler.refreshProjectOutputs()

    const wxmlContent = await readTestFile('output/components/NativeSlotPanel.wxml')
    const jsonContent = await readTestFile('output/components/NativeSlotPanel.json')
    const jsContent = await readTestFile('output/components/NativeSlotPanel.js')
    const runtime = await readTestFile('output/runtime-injection.js')
    const json = JSON.parse(jsonContent)
    const runtimeModule = { exports: {} }
    let options: unknown
    runInNewContext(runtime, { module: runtimeModule })
    runInNewContext(jsContent, {
      require: () => runtimeModule.exports,
      Component: (config: { options?: unknown }) => { options = config.options }
    })

    expect(wxmlContent).toContain('<slot name="header"></slot>')
    expect(wxmlContent).toContain('<slot name="footer"></slot>')
    expect(wxmlContent).toContain('<slot></slot>')
    expect(options).toEqual({ multipleSlots: true })
    expect(json.styleIsolation).toBe('apply-shared')
    expect(json.options).toBeUndefined()
  })

  it('应该在静态父子组件范围内把 provide/inject 映射为原生 properties 与 WXML 属性透传', async () => {
    const childContent = `<template>
  <view class="badge">{{ theme }}:{{ accent }}</view>
</template>

<script setup lang="ts">
import { inject } from 'vue'

const theme = inject('theme', 'light')
const accent = inject('accent', 'blue')
</script>`

    const parentContent = `<template>
  <view class="page">
    <ThemeBadge />
  </view>
</template>

<script setup lang="ts">
import { ref, provide } from 'vue'
import ThemeBadge from '../components/ThemeBadge.vue'

const currentTheme = ref('dark')
provide('theme', currentTheme)
provide('accent', 'emerald')
</script>`

    const childPath = await createTestFile('components/ThemeBadge.vue', childContent)
    const parentPath = await createTestFile('pages/provide-demo/index.vue', parentContent)
    testFiles.push('components/ThemeBadge.vue', 'pages/provide-demo/index.vue')

    await compiler.compileFile(childPath)
    await compiler.compileFile(parentPath)
    await compiler.refreshProjectOutputs()

    const parentWxml = await readTestFile('output/pages/provide-demo/index.wxml')
    const childJs = await readTestFile('output/components/ThemeBadge.js')
    const runtime = await readTestFile('output/runtime-injection.js')

    expect(() => parse(childJs, { sourceType: 'script' })).not.toThrow()
    expect(parentWxml).toContain('__inject_theme="{{currentTheme}}"')
    expect(parentWxml).toContain('__inject_accent="emerald"')

    const runtimeModule = { exports: {} }
    let childOptions: any
    runInNewContext(runtime, { module: runtimeModule })
    runInNewContext(childJs, {
      require: () => runtimeModule.exports,
      Component: (config: any) => { childOptions = config }
    })

    expect(childOptions.properties.__inject_theme.type.name).toBe('String')
    expect(childOptions.properties.__inject_theme.value).toBe('light')
    expect(childOptions.properties.__inject_accent.type.name).toBe('String')
    expect(childOptions.properties.__inject_accent.value).toBe('blue')
    expect(typeof childOptions.observers?.__inject_theme).toBe('function')
  })

  it('应该对动态/Symbol key 及页面级 inject 保持显式 provide/inject 降级记录', async () => {
    const componentContent = `<template>
  <view>{{ theme }}</view>
</template>

<script setup lang="ts">
import { provide, inject } from 'vue'

const THEME_KEY = Symbol('theme')
provide(THEME_KEY, 'dark')
const theme = inject(THEME_KEY, 'light')
</script>`

    const componentPath = await createTestFile('components/ProvideInjectCard.vue', componentContent)
    testFiles.push('components/ProvideInjectCard.vue')

    await compiler.compileFile(componentPath)

    const jsContent = await readTestFile('output/components/ProvideInjectCard.js')

    expect(() => parse(jsContent, { sourceType: 'script' })).not.toThrow()

    expect(jsContent).toContain('provide/inject 降级')
    expect(jsContent).toContain('Vue dependency injection')

    expect(jsContent).not.toContain('provide(')
    expect(jsContent).not.toContain('inject(')
    expect(jsContent).not.toContain('"theme": "inject')
    expect(jsContent).not.toContain('__provide')
    expect(jsContent).not.toContain('__inject')
  })
})
