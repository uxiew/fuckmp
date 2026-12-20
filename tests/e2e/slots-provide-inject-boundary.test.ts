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
import ThemeBadge from '../../components/ThemeBadge.vue'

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
    expect(parentWxml).toContain(`fmp-inject="{{fmpInjection.merge(null, [['k_theme', fmpProvide_k_theme, 'o'], ['k_accent', fmpProvide_k_accent]])}}"`)

    const runtimeModule = { exports: {} }
    let childOptions: any
    runInNewContext(runtime, { module: runtimeModule })
    runInNewContext(childJs, {
      require: () => runtimeModule.exports,
      Component: (config: any) => { childOptions = config }
    })

    expect(childOptions.properties.fmpInject.type.name).toBe('Object')
    expect(childOptions.properties.fmpInject.value).toEqual({})
    expect(typeof childOptions.observers?.fmpInject).toBe('function')
  })

  it('应该对具名提供值的动态 key 保持显式 provide/inject 降级记录', async () => {
    const componentContent = `<template>
  <view>{{ theme }}</view>
</template>

<script setup lang="ts">
import { provide, inject } from 'vue'

let THEME_KEY = Symbol('theme')
const providedTheme = 'dark'
provide(THEME_KEY, providedTheme)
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

  it('应该在编译期静态解析作用域插槽参数，并对无法解析的 slot props 给出明确警告', async () => {
    const cardPath = await createTestFile('components/ScopedCard.vue', `<template>
  <view class="card">
    <slot name="item" :row="row" :label="'Row'" :count="3" />
    <slot :internal="state" />
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
defineProps<{ row: { title: string } }>()
defineSlots<{ item(props: { row: { title: string }; label: string; count: number }): unknown; default(props: { internal: number }): unknown }>()
const state = ref(1)
</script>`)
    const pagePath = await createTestFile('pages/ScopedCardPage.vue', `<template>
  <ScopedCard :row="current">
    <template #item="{ row, label, count: n }">
      <view class="title" :data-label="label">{{ row.title }} {{ label }} {{ n }}</view>
      <view v-for="row in extra" :key="row">{{ row }}</view>
    </template>
    <template #default="{ internal }">{{ internal }}</template>
  </ScopedCard>
  <ScopedCard :row="current" v-slot="props">{{ props.internal }}</ScopedCard>
  <ScopedCard :row="current"><template #item="props">{{ props['row'].title }}</template></ScopedCard>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import ScopedCard from '../components/ScopedCard.vue'
const current = ref({ title: 'Native' })
const extra = ref(['x'])
</script>`)
    testFiles.push('components/ScopedCard.vue', 'pages/ScopedCardPage.vue')
    const warnings: Array<{ message: string; line?: number }> = []
    await compiler.compileFile(cardPath, warnings)
    await compiler.compileFile(pagePath, warnings)
    expect(warnings).toContainEqual(expect.objectContaining({
      file: cardPath, line: 4, message: expect.stringContaining('作用域插槽声明降级')
    }))
    const pageWarnings = warnings.filter(warning => String(Reflect.get(warning, 'file')).includes('ScopedCardPage'))
    expect(pageWarnings.map(warning => warning.message)).toEqual([
      '模板降级: scoped slots',
      expect.stringContaining('作用域插槽降级: <ScopedCard> 的插槽 "default"："internal" 无法静态解析'),
      expect.stringContaining('作用域插槽降级: <ScopedCard> 的插槽 "default"："props.internal" 无法静态解析')
    ])
    expect(pageWarnings.slice(1).map(warning => warning.line)).toEqual([7, 9])

    const wxml = await readTestFile('output/pages/ScopedCardPage.wxml')
    expect(wxml).toMatch(/<view slot="item"><view [^>]*data-label="\{\{'Row'\}\}"[^>]*>\{\{current\.title\}\} \{\{'Row'\}\} \{\{3\}\}<\/view>/)
    expect(wxml).toMatch(/<view wx:for="\{\{extra\}\}"[^>]*>\{\{row\}\}<\/view>/)
    expect(wxml).toContain('<view slot="item">{{current.title}}</view>')
    expect(wxml).not.toContain('<template')
    expect(wxml).not.toMatch(/\{\{(?:internal|props\.internal)\}\}/)
    expect(wxml).not.toContain('&quot;')
  })

  it.each(['native', 'inline'])('应该按实例渲染默认、具名和作用域插槽的 fallback（%s）', async mode => {
    const component = 'components/FallbackCard.vue'
    const page = 'pages/FallbackCardPage.vue'
    const componentPath = await createTestFile(component, `<template fmp-mode="${mode}">
  <view class="card">
    <slot>Fallback default</slot>
    <slot name="h"><text>Fallback heading</text></slot>
    <slot name="s" :x="1">Fallback scoped</slot>
  </view>
</template>`)
    const pagePath = await createTestFile(page, `<template>
  <FallbackCard id="omitted">
    <!-- comment only -->
  </FallbackCard>
  <FallbackCard id="supplied">
    Override default
    <template #h><text>Override heading</text></template>
    <template #s="{ x }"><text>Override scoped:{{ x }}</text></template>
  </FallbackCard>
  <FallbackCard id="partial">
    <template #default><!-- comment only --></template>
    <template #h></template>
    <template #s><text>Override partial</text></template>
  </FallbackCard>
</template>
<script setup>
import FallbackCard from '../components/FallbackCard.vue'
</script>`)
    testFiles.push(component, page)
    if (mode === 'native') await compiler.compileFile(componentPath)
    await compiler.compileFile(pagePath)
    await compiler.refreshProjectOutputs()

    const caller = await readTestFile('output/pages/FallbackCardPage.wxml')
    if (mode === 'inline') {
      expect(caller).toMatch(/<view [^>]*id="omitted"[^>]*>\s*Fallback default<text>Fallback heading<\/text>Fallback scoped<\/view>/)
      expect(caller).toMatch(/<view [^>]*id="supplied"[^>]*>\s*Override default\s*<text>Override heading<\/text><text>Override scoped:\{\{1\}\}<\/text><\/view>/)
      expect(caller).toMatch(/<view [^>]*id="partial"[^>]*>\s*Fallback default<text>Fallback heading<\/text><text>Override partial<\/text><\/view>/)
      expect(caller).not.toContain('<slot')
      return
    }

    expect(caller).toContain('<fallback-card fmp-attr-x6964="omitted"></fallback-card>')
    expect(caller).toMatch(/<fallback-card fmp-slot-presence="\{\{.*\}\}" fmp-attr-x6964="supplied">\s*Override default\s*<view slot="h"><text>Override heading<\/text><\/view><view slot="s"><text>Override scoped:\{\{1\}\}<\/text><\/view><\/fallback-card>/)
    expect(caller).toContain('<fallback-card fmp-slot-presence="{{ { s_73: true } }}" fmp-attr-x6964="partial"><view slot="s"><text>Override partial</text></view></fallback-card>')
    expect(caller).toContain('fmp-slot-presence="{{ { s_64656661756c74: true, s_68: true, s_73: true } }}"')

    const callee = await readTestFile('output/components/FallbackCard.wxml')
    expect(callee).toContain('<slot></slot></block><block wx:else>Fallback default</block>')
    expect(callee).toContain('<slot name="h"></slot></block><block wx:else><text>Fallback heading</text></block>')
    expect(callee).toMatch(/<slot name="s"[^>]*><\/slot><\/block><block wx:else>Fallback scoped<\/block>/)
    for (const key of ['s_64656661756c74', 's_68', 's_73']) {
      expect(callee).toContain(`wx:if="{{fmpSlotPresence.${key}}}"`)
    }

    const runtimeModule = { exports: {} }
    runInNewContext(await readTestFile('output/runtime-injection.js'), { module: runtimeModule })
    let options: any
    runInNewContext(await readTestFile('output/components/FallbackCard.js'), {
      require: () => runtimeModule.exports,
      Component: (config: unknown) => { options = config }
    })
    expect(options.options).toEqual({ multipleSlots: true })
    expect(options.properties.fmpSlotPresence.type.name).toBe('Object')
    expect(options.properties.fmpSlotPresence.value).toEqual({})
  })

  it.each(['native', 'inline'])('应该保留具名插槽的条件和 fallback（%s）', async mode => {
    const component = 'components/ConditionalSlotCard.vue'
    const page = 'pages/ConditionalSlotPage.vue'
    const componentPath = await createTestFile(component, `<template fmp-mode="${mode}">
  <view><slot name="x"><text>Fallback</text></slot></view>
</template>`)
    const pagePath = await createTestFile(page, `<template>
  <ConditionalSlotCard><template #x v-if="on"><text>Override</text></template></ConditionalSlotCard>
</template>
<script setup>
import { ref } from 'vue'
import ConditionalSlotCard from '../components/ConditionalSlotCard.vue'
const on = ref(false)
</script>`)
    testFiles.push(component, page)
    if (mode === 'native') await compiler.compileFile(componentPath)
    await compiler.compileFile(pagePath)
    await compiler.refreshProjectOutputs()

    const caller = await readTestFile('output/pages/ConditionalSlotPage.wxml')
    if (mode === 'inline') {
      expect(caller).toContain('<text wx:if="{{on}}">Override</text><text wx:else>Fallback</text>')
    } else {
      expect(caller).toContain('fmp-slot-presence="{{ { s_78: (on) } }}"')
      expect(caller).toContain('<view slot="x" wx:if="{{on}}"><text>Override</text></view>')
      const callee = await readTestFile('output/components/ConditionalSlotCard.wxml')
      expect(callee).toContain('<block wx:if="{{fmpSlotPresence.s_78}}"><slot name="x"></slot></block><block wx:else><text>Fallback</text></block>')
    }
  })
})
