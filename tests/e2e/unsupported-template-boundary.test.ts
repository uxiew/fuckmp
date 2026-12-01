/**
 * 仍不宣称支持的 Vue 模板能力在原生目标下的边界测试。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'path'
import { parse } from '@babel/parser'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import type { CompileResult } from '@/types/index.js'
import { VueTemplateTransformer } from '@/transformer/vue-template-transformer.js'
import * as vueTemplate from '@/transformer/vue-template-transformer-utils.js'
import { createTestFile, getTestDir, readTestFile, removeTestFile } from '../setup.js'

describe('unsupported Vue template capabilities 原生目标边界', () => {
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

  it('Vue AST 转换异常时保留原生 WXML 字符串回退并公开编译警告', async () => {
    const file = 'pages/TemplateAstFallback.vue'
    const page = await createTestFile(file, '<template><div>fallback</div></template>')
    testFiles.push(file)
    const render = vi.spyOn(vueTemplate, 'transformVueTemplateASTNode').mockImplementationOnce(() => {
      throw new Error('test AST transformation failure')
    })
    const warnings: CompileResult['warnings'] = []
    try {
      await compiler.compileFile(page, warnings)
      expect(render).toHaveBeenCalledOnce()
      const wxml = await readTestFile('output/pages/TemplateAstFallback.wxml')
      expect(wxml).toContain('<view>fallback</view>')
      expect(warnings).toContainEqual({
        file: page,
        message: '模板降级: Vue AST 转换异常，已回退到模板字符串转换'
      })
    } finally {
      render.mockRestore()
    }
  })

  it('Vue AST 转换器拒绝时保留旧模板转换器产物并公开编译警告', async () => {
    const file = 'pages/LegacyTemplateFallback.vue'
    const page = await createTestFile(file, '<template><view>legacy fallback</view></template>')
    testFiles.push(file)
    const render = vi.spyOn(VueTemplateTransformer.prototype, 'transformTemplate')
      .mockRejectedValueOnce(new Error('test AST transformer rejection'))
    const warnings: CompileResult['warnings'] = []
    try {
      await compiler.compileFile(page, warnings)
      expect(render).toHaveBeenCalledOnce()
      const wxml = await readTestFile('output/pages/LegacyTemplateFallback.wxml')
      expect(wxml).toContain('<view>legacy fallback</view>')
      expect(warnings).toContainEqual({
        file: page,
        message: '模板降级: Vue AST 转换异常，已回退到旧模板转换器'
      })
    } finally {
      render.mockRestore()
    }
  })

  it('应该为 scoped slots / dynamic slots 输出明确边界而不是伪 runtime', async () => {
    const componentContent = `<template>
  <slot name="item" :row="row" />
</template>

<script setup lang="ts">
defineProps<{ row: { title: string } }>()
</script>`
    const pageContent = `<template>
  <ScopedSlotCard :row="row">
    <template #[activeSlot]="slotProps">
      <view>{{ slotProps.row.title }}</view>
    </template>
  </ScopedSlotCard>
</template>

<script setup lang="ts">
import ScopedSlotCard from '@/components/ScopedSlotCard.vue'

const activeSlot = 'item'
const row = { title: 'Native boundary' }
</script>`

    const componentPath = await createTestFile('components/ScopedSlotCard.vue', componentContent)
    const pagePath = await createTestFile('pages/ScopedSlotPage.vue', pageContent)
    testFiles.push('components/ScopedSlotCard.vue', 'pages/ScopedSlotPage.vue')

    await compiler.compileFile(componentPath)
    await compiler.compileFile(pagePath)

    const componentJs = await readTestFile('output/components/ScopedSlotCard.js')
    const pageJs = await readTestFile('output/pages/ScopedSlotPage.js')

    expect(() => parse(componentJs, { sourceType: 'script' })).not.toThrow()
    expect(() => parse(pageJs, { sourceType: 'script' })).not.toThrow()

    expect(componentJs).toContain('scoped slots / dynamic slots 降级')
    expect(pageJs).toContain('scoped slots / dynamic slots 降级')
    expect(componentJs).toContain('不生成 scoped/dynamic slots runtime')
    expect(pageJs).toContain('不生成 scoped/dynamic slots runtime')

    for (const content of [componentJs, pageJs]) {
      expect(content).not.toContain('__scopedSlot')
      expect(content).not.toContain('__dynamicSlot')
      expect(content).not.toContain('__slotsRuntime')
      expect(content).not.toContain('template runtime')
    }
  })

  it('应该为 transition / keep-alive 输出明确边界而不是伪 runtime', async () => {
    const componentContent = `<template>
  <view class="shell">
    <Transition name="fade">
      <view v-if="visible">Visible</view>
    </Transition>
    <KeepAlive>
      <UserCard />
    </KeepAlive>
  </view>
</template>

<script setup lang="ts">
import UserCard from '@/components/UserCard.vue'

const visible = true
</script>`

    const componentPath = await createTestFile('components/TransitionKeepAliveCard.vue', componentContent)
    testFiles.push('components/TransitionKeepAliveCard.vue')

    const warnings: Array<{ file: string; line?: number; message: string }> = []
    await compiler.compileFile(componentPath, warnings)
    expect(warnings).toContainEqual(expect.objectContaining({
      file: componentPath, line: 3, message: expect.stringContaining('微信原生不支持 Vue Transition')
    }))
    expect(warnings.some(warning => warning.message.includes('未找到组件 <Transition>'))).toBe(false)
    expect(await readTestFile('output/components/TransitionKeepAliveCard.wxml')).toContain('Visible')
    const jsContent = await readTestFile('output/components/TransitionKeepAliveCard.js')

    expect(() => parse(jsContent, { sourceType: 'script' })).not.toThrow()

    expect(jsContent).toContain('transition / keep-alive 降级')
    expect(jsContent).toContain('不生成 transition/keep-alive runtime')
    expect(jsContent).not.toContain('__transition')
    expect(jsContent).not.toContain('__keepAlive')
    expect(jsContent).not.toContain('transition runtime')
  })
})
