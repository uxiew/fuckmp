/**
 * defineModel + v-model 原生微信小程序闭环缺口测试。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'path'
import { parse } from '@babel/parser'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { logger } from '@/utils/index.js'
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

    expect(childWxml).toContain('value="{{_fmpTrim_1 && _fmpTrim_1.trimmed === modelValue ? _fmpTrim_1.raw : modelValue}}"')
    expect(childWxml).toContain('bindinput="_handleTrimInput_modelValue"')
    expect(childWxml).toContain('bindblur="_handleTrimBlur_modelValue"')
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
      .toEqual([12, 13, 14].map(line => [path, line]))

    const { options, wxml } = await loadWeChatRegistration(join(getTestDir(), 'output'), base, register)
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    await flushWeChatWatchers()
    setData.mockClear()
    const handlers = [...wxml.matchAll(/\bbind[^=\s]*="([^"]+)"/g)].map(match => match[1]!)
    expect(handlers).toHaveLength(11)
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
    expect(setData.mock.calls.map(([patch]) => patch)).toEqual([expect.objectContaining({ 'form.title': 'new title' })])
  })

  it.each(['Page', 'Component'] as const)('%s 写回循环项和下标表达式，并保留不可写目标的单向绑定', async register => {
    const base = register === 'Page' ? 'pages/IndexedModel' : 'components/IndexedModel'
    const file = base + '.vue'
    const path = await createTestFile(file, `<template>
  <view>
    <input id="row" v-for="r in rows" v-model.trim="r.txt" />
    <input id="index" v-for="(r, i) in rows" v-model.number="rows[i].txt" />
    <view v-for="(group, gi) in groups">
      <input id="nested" v-for="(r, ri) in group.rows" v-model="groups[gi].rows[ri].txt" />
      <input id="nestedAlias" v-for="r in group.rows" v-model="r.txt" />
    </view>
    <input id="unsupported" v-for="r in filtered" v-model="r.txt" />
    <input id="dynamic" v-model="rows[key].txt" />
  </view>
</template>
<script setup>
import { computed, reactive, ref, watch } from 'vue'
const rows = ref([{ txt: 'a' }, { txt: 'b' }])
const groups = reactive([{ rows: [{ txt: 'c' }] }, { rows: [{ txt: 'd' }, { txt: 'e' }] }])
const filtered = computed(() => rows.value.filter(r => r.txt !== ''))
const key = ref(0)
const hits = ref(0)
const first = computed(() => groups[1].rows[0].txt)
watch(first, () => { hits.value++ })
</script>`)
    testFiles.push(file)
    const warnings: Array<{ message: string; line?: number }> = []
    await compiler.compileFile(path, warnings)
    expect(warnings.filter(warning => warning.message.includes('v-model')).map(warning => warning.line)).toEqual([9])
    const { options, wxml } = await loadWeChatRegistration(join(getTestDir(), 'output'), base, register)
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    await flushWeChatWatchers()
    setData.mockClear()
    const edit = (id: string, indices: number[], value: string) => {
      const tag = wxml.match(new RegExp(`<input[^>]* id="${id}"[^>]*>`))?.[0] ?? ''
      const handler = tag.match(/bindinput="([^"]+)"/)?.[1] ?? ''
      const attrs = [...tag.matchAll(/data-fmp-model-i(\d+)="{{([^}]+)}}"/g)]
      expect(attrs).toHaveLength(indices.length)
      const dataset = Object.fromEntries(attrs.map(([, slot], i) => [`fmpModelI${slot}`, indices[i]]))
      instance[handler]({ currentTarget: { dataset }, detail: { value } })
      return attrs.map(([, , alias]) => alias)
    }
    expect(edit('row', [1], '  trimmed  ')).toEqual([expect.stringMatching(/^__fmpIndex/)])
    expect(edit('index', [0], '42')).toEqual(['i'])
    expect(edit('nested', [1, 0], 'new nested')).toEqual(['gi', 'ri'])
    expect(edit('nestedAlias', [1, 1], 'new alias')).toEqual(['gi', expect.stringMatching(/^__fmpIndex/)])
    expect(edit('nestedAlias', [1, -1], 'ignored')).toHaveLength(2)
    expect(setData).not.toHaveBeenCalled()
    await flushWeChatWatchers()
    expect(instance.data.rows).toEqual([{ txt: 42 }, { txt: 'trimmed' }])
    expect(instance.data.groups).toEqual([{ rows: [{ txt: 'c' }] }, { rows: [{ txt: 'new nested' }, { txt: 'new alias' }] }])
    expect(instance.data.hits).toBe(1)
    expect(instance.viewData).toEqual(instance.data)
    expect(setData).toHaveBeenCalledTimes(1)
    expect(setData.mock.calls[0]?.[0]).toMatchObject({
      'rows[1].txt': 'trimmed',
      'rows[0].txt': 42,
      'groups[1].rows[0].txt': 'new nested',
      'groups[1].rows[1].txt': 'new alias'
    })
    const unsupported = wxml.match(/<input[^>]* id="unsupported"[^>]*>/)?.[0]
    expect(unsupported).toContain('value="{{r.txt}}"')
    expect(unsupported).not.toContain('bindinput')
    expect(wxml).toMatch(/<input[^>]* id="dynamic"[^>]*data-fmp-model-i0="{{key}}"/)
  })

  it.each(['Page', 'Component'] as const)('%s 写回常量和动态下标，数组用括号路径、对象数字键用点路径', async register => {
    const base = register === 'Page' ? 'pages/KeyedModel' : 'components/KeyedModel'
    const file = base + '.vue'
    const path = await createTestFile(file, `<template>
  <view>
    <input id="constant" v-model="rows[0].txt" />
    <input id="dynamic" v-model="rows[idx].txt" />
    <input id="objectConstant" v-model="byId[7].name" />
    <input id="objectDynamic" v-model.trim="byId[state.key].name" />
  </view>
</template>
<script setup>
import { reactive, ref } from 'vue'
const rows = ref([{ txt: 'a' }, { txt: 'b' }])
const idx = ref(1)
const byId = reactive({ 7: { name: 'seven' }, 9: { name: 'nine' } })
const state = reactive({ key: 9 })
</script>`)
    testFiles.push(file)
    const warnings: Array<{ message: string; line?: number }> = []
    await compiler.compileFile(path, warnings)
    expect(warnings.filter(warning => warning.message.includes('v-model'))).toEqual([])
    const { options, wxml } = await loadWeChatRegistration(join(getTestDir(), 'output'), base, register)
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    await flushWeChatWatchers()
    setData.mockClear()
    const edit = (id: string, indices: unknown[], value: string) => {
      const tag = wxml.match(new RegExp(`<input[^>]* id="${id}"[^>]*>`))?.[0] ?? ''
      const handler = tag.match(/bindinput="([^"]+)"/)?.[1] ?? ''
      const attrs = [...tag.matchAll(/data-fmp-model-i(\d+)="{{([^}]+)}}"/g)]
      expect(attrs).toHaveLength(indices.length)
      const dataset = Object.fromEntries(attrs.map(([, slot], i) => [`fmpModelI${slot}`, indices[i]]))
      instance[handler]({ currentTarget: { dataset }, detail: { value } })
      return attrs.map(([, , expression]) => expression)
    }
    expect(edit('constant', [], 'A')).toEqual([])
    expect(edit('dynamic', [1], 'B')).toEqual(['idx'])
    expect(edit('dynamic', [5], 'ignored')).toEqual(['idx'])
    expect(edit('objectConstant', [], 'SEVEN')).toEqual([])
    expect(edit('objectDynamic', [9], '  NINE  ')).toEqual(['state.key'])
    expect(edit('objectDynamic', ['__proto__'], 'ignored')).toEqual(['state.key'])
    await flushWeChatWatchers()
    expect(instance.data.rows).toEqual([{ txt: 'A' }, { txt: 'B' }])
    expect(instance.data.byId).toEqual({ 7: { name: 'SEVEN' }, 9: { name: 'NINE' } })
    expect(Array.isArray(instance.data.byId)).toBe(false)
    expect(instance.viewData).toEqual(instance.data)
    expect(Object.assign({}, ...setData.mock.calls.map(([patch]) => patch))).toMatchObject({
      'rows[0].txt': 'A',
      'rows[1].txt': 'B',
      'byId.7.name': 'SEVEN',
      'byId.9.name': 'NINE',
      _fmpTrim_1: { raw: '  NINE  ', trimmed: 'NINE', k0: 9 }
    })
  })

  it('只消除已原生映射的控件的 Vue v-model 标签告警', async () => {
    const file = 'pages/NativeFormDiagnostics.vue'
    const path = await createTestFile(file, `<template>
  <switch v-model="value" />
  <slider v-model="value" />
  <picker v-model="value" />
  <view v-model="value" />
</template>
<script setup>
import { ref } from 'vue'
const value = ref(0)
</script>`)
    testFiles.push(file)
    const warn = vi.spyOn(logger, 'warn')
    try {
      await compiler.compileFile(path)
      const messages = warn.mock.calls.map(([message]) => message)
      expect(messages.filter(message => message.includes('v-model can only be used')).join('\n').match(/v-model can only be used/g))
        .toHaveLength(1)
      expect(messages.some(message => message.includes('不支持标签 <view>'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })
})
