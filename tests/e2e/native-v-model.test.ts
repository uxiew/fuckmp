/**
 * defineModel + v-model 原生微信小程序闭环缺口测试。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'path'
import { parse } from '@babel/parser'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createTestFile, getTestDir, readTestFile, removeTestFile } from '../setup.js'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

describe('defineModel + v-model 原生闭环', () => {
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

  it('应该把 defineModel 与组件 v-model 编译为 properties、update 事件和原生 handler', async () => {
    const childContent = `<template>
  <view class="model-input">
    <input v-model="modelValue" />
    <input v-model="title" />
  </view>
</template>

<script setup lang="ts">
const modelValue = defineModel<string>({ default: '' })
const title = defineModel<string>('title', { default: 'Untitled' })
</script>`

    const pageContent = `<template>
  <view class="model-page">
    <ModelInput v-model="content" v-model:title="title" />
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import ModelInput from '@/components/ModelInput.vue'

const content = ref('hello')
const title = ref('initial title')
</script>`

    const childPath = await createTestFile('components/ModelInput.vue', childContent)
    const pagePath = await createTestFile('pages/ModelPage.vue', pageContent)
    testFiles.push('components/ModelInput.vue', 'pages/ModelPage.vue')

    await compiler.compileFile(childPath)
    await compiler.compileFile(pagePath)

    const childJs = await readTestFile('output/components/ModelInput.js')
    const childWxml = await readTestFile('output/components/ModelInput.wxml')
    const pageJs = await readTestFile('output/pages/ModelPage.js')
    const pageWxml = await readTestFile('output/pages/ModelPage.wxml')

    expect(() => parse(childJs, { sourceType: 'script' })).not.toThrow()
    expect(() => parse(pageJs, { sourceType: 'script' })).not.toThrow()

    // 子组件 defineModel 应生成原生 properties，而不是落入 data 或伪 runtime。
    expect(childJs).toContain('modelValue: {')
    expect(childJs).toContain('title: {')

    // 子组件内部 input v-model 应使用原生 input handler，并向父组件发出 update:* 事件。
    expect(childWxml).toContain('value="{{modelValue}}"')
    expect(childWxml).toContain('bindinput="_handleInput_modelValue"')
    expect(childJs).toContain("this.triggerEvent('update:modelValue', value)")
    expect(childWxml).toContain('value="{{title}}"')
    expect(childWxml).toContain('bindinput="_handleInput_title"')
    expect(childJs).toContain("this.triggerEvent('update:title', value)")

    // 父组件自定义组件 v-model 应转换为属性绑定 + update:* 事件监听。
    expect(pageWxml).toContain('<model-input')
    expect(pageWxml).toContain('model-value="{{content}}"')
    expect(pageWxml).toContain('bind:update:modelValue="_handleUpdate_content"')
    expect(pageWxml).toContain('title="{{title}}"')
    expect(pageWxml).toContain('bind:update:title="_handleUpdate_title"')

    // 父页面 update handler 从 event.detail 回写 ref。
    expect(pageJs).toContain('_handleUpdate_content: function(event)')
    expect(pageJs).toContain('_handleUpdate_title: function(event)')
    expect(pageJs).toContain('const value = event.detail')
    expect(pageJs).toContain('this.content.value = value')
    expect(pageJs).toContain('this.title.value = value')

    const output = join(getTestDir(), 'output')
    const child = await loadWeChatRegistration(output, 'components/ModelInput', 'Component')
    const page = await loadWeChatRegistration(output, 'pages/ModelPage', 'Page')
    const childInstance = createWeChatInstance(child.options)
    const pageInstance = createWeChatInstance(page.options)
    runWeChatLifecycle(childInstance, 'attached')
    runWeChatLifecycle(pageInstance, 'onLoad')
    dispatchWeChatEvent(childInstance, child.wxml, 'input', 'input', { value: 'from child' })
    expect(childInstance.triggerEvent).toHaveBeenCalledWith('update:modelValue', 'from child')
    dispatchWeChatEvent(pageInstance, page.wxml, 'model-input', 'update:modelValue', 'from child')
    expect(pageInstance.content.value).toBe('from child')
  })

  it('应该把 defineModel tuple 解构与输入修饰符编译为原生 handler', async () => {
    const childContent = `<template>
  <view class="model-input">
    <input v-model.trim="modelValue" />
    <input v-model.number="count" />
  </view>
</template>

<script setup lang="ts">
const [modelValue, modelModifiers] = defineModel<string>({ default: '' })
const [count, countModifiers] = defineModel<number>('count', { default: 0 })
</script>`

    const childPath = await createTestFile('components/ModelModifierInput.vue', childContent)
    testFiles.push('components/ModelModifierInput.vue')

    await compiler.compileFile(childPath)

    const childJs = await readTestFile('output/components/ModelModifierInput.js')
    const childWxml = await readTestFile('output/components/ModelModifierInput.wxml')

    expect(() => parse(childJs, { sourceType: 'script' })).not.toThrow()

    expect(childJs).toContain('modelValue: {')
    expect(childJs).toContain('type: String')
    expect(childJs).toContain('value: ""')
    expect(childJs).toContain('count: {')
    expect(childJs).toContain('type: Number')
    expect(childJs).toContain('value: 0')

    expect(childWxml).toContain('value="{{modelValue}}"')
    expect(childWxml).toContain('bindinput="_handleTrimInput_modelValue"')
    expect(childWxml).toContain('value="{{count}}"')
    expect(childWxml).toContain('bindinput="_handleNumberInput_count"')

    expect(childJs).toContain("this.triggerEvent('update:modelValue', value)")
    expect(childJs).toContain("this.triggerEvent('update:count', value)")
    expect(childJs).not.toContain('modelModifiers')
    expect(childJs).not.toContain('countModifiers')
  })

  it.each(['Page', 'Component'] as const)('%s 原生表单绑定写回响应式源并省略不支持的绑定', async register => {
    const base = register === 'Page' ? 'pages/NativeForm' : 'components/NativeForm'
    const file = base + '.vue'
    const path = await createTestFile(file, `<template>
  <view>
    <input id="name" v-model="name" />
    <textarea id="title" v-model.trim="form.title" />
    <input id="computed" v-model.lazy.trim.number="writable" />
    <input id="objectRef" v-model="objectRef.title" />
    <radio-group id="radio" v-model="radio" />
    <checkbox-group id="checks" v-model="checks" />
    <picker id="picker" v-model.number="picker" />
    <switch id="switch" v-model="enabled" />
    <slider id="slider" v-model="slider" />
    <input id="invalid" v-model="readonlyValue" />
    <input id="unknown" v-model="unbound.title" />
    <input id="modifier" v-model.extra="name" />
    <input v-for="name in names" id="scoped" v-model="name.title" />
  </view>
</template>
<script setup>
import { computed, reactive, ref, watch } from 'vue'
const name = ref('')
const names = ref([{ title: '' }])
const form = reactive({ title: '' })
const objectRef = ref({ title: '' })
const number = ref(1)
const radio = ref('')
const checks = ref([])
const picker = ref(0)
const enabled = ref(false)
const slider = ref(0)
const readonlyValue = computed(() => name.value)
const writable = computed({ get: () => number.value * 2, set: value => { number.value = value / 2 } })
const hits = ref(0)
watch(name, () => { hits.value++ })
</script>`)
    testFiles.push(file)
    const warnings: Array<{ file: string; message: string; line?: number }> = []
    await compiler.compileFile(path, warnings)
    expect(warnings.filter(warning => warning.message.includes('v-model')).map(warning => [warning.file, warning.line]))
      .toEqual([12, 13, 14, 15].map(line => [path, line]))

    const { options, wxml } = await loadWeChatRegistration(join(getTestDir(), 'output'), base, register)
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    const handlers = [...wxml.matchAll(/\bbind[^=\s]*="([^"]+)"/g)].map(match => match[1]!)
    expect(handlers).toHaveLength(9)
    for (const handler of handlers) expect(typeof instance[handler]).toBe('function')
    expect(wxml).toContain('checked="{{enabled}}"')

    const matrix = [
      ['name', 'input', 'Alice'],
      ['title', 'input', '  new title  '],
      ['computed', 'blur', '  42  '],
      ['objectRef', 'input', 'new object title'],
      ['radio', 'change', 'b'],
      ['checks', 'change', ['a', 'c']],
      ['picker', 'change', '2'],
      ['switch', 'change', true],
      ['slider', 'change', 80]
    ] as const
    for (const [id, event, value] of matrix) dispatchWeChatEvent(instance, wxml, '#' + id, event, { value })
    await flushWeChatWatchers()
    expect(instance.data).toMatchObject({
      name: 'Alice', form: { title: 'new title' }, writable: 42, number: 21,
      objectRef: { title: 'new object title' }, radio: 'b', checks: ['a', 'c'], picker: 2,
      enabled: true, slider: 80, readonlyValue: 'Alice', hits: 1
    })
    expect(setData.mock.calls.map(([patch]) => patch)).toContainEqual({ 'form.title': 'new title' })
  })
})
