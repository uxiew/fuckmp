import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createWeChatInstance as createInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

describe('阶段一：脚本原生输出契约', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'fuckmp-native-script-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function compile(path: string, template: string, script: string) {
    const input = join(root, 'src')
    const output = join(root, 'out')
    const source = join(input, path + '.vue')
    await mkdir(dirname(source), { recursive: true })
    await writeFile(source, `<template>${template}</template>\n<script setup lang="ts">${script}</script>`)
    const compiler = new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' })
    const result = await compiler.compile()
    return { result, output }
  }

  async function readRegistration(output: string, path: string, register: 'Component' | 'Page') {
    const { options, wxml, js, runtime } = await loadWeChatRegistration(output, path, register)
    expect(js).not.toMatch(/\bdefine(?:Props|Model|Emits)\s*[(<]|from ['"]vue['"]|createApp\(|document\./)
    expect(runtime).not.toMatch(/createVNode|mountComponent|document\.|function (watch|provide|inject)\(/)
    return { options, wxml, js, runtime }
  }

  it('initializes expressions per component instance and preserves literal data', async () => {
    const path = 'components/Dynamic'
    const { result, output } = await compile(path, '<view>{{ now }} {{ count }} {{ fromMethod }} {{ stamp }}</view>', `
      import { ref, computed, onMounted } from 'vue'
      import type { External } from './not-bundled'
      const props = defineProps<{ initial: number }>()
      const now = 'new Date()'
      const lastActive = 'this.cleanup()'
      const strings = { code: '() => true', bool: 'false' }
      const date = ref(new Date(0))
      const stamp = ref(new Date())
      const count = ref(props.initial)
      function base() { return props.initial + 1 }
      const fromMethod = ref(base())
      const ordinary = base()
      const derived = ref(ordinary + count.value)
      const skipped = ref<External>(globalThis.external())
      const sum = computed(() => fromMethod.value + derived.value + ordinary)
      onMounted(() => { count.value++ })
    `)
    expect(result.errors).toEqual([])
    expect(result.warnings).toContainEqual({
      file: join(root, 'src', path + '.vue'),
      line: 16,
      message: '脚本降级: 已省略变量 skipped 的初始化：初始表达式无法在原生实例中执行'
    })
    const { options, js, wxml } = await readRegistration(output, path, 'Component')
    expect(js).toContain('Component(createComponent(componentOptions))')
    expect(js).toContain('initialize: function()')
    expect(js).not.toContain('external()')
    expect(wxml).toContain('{{fromMethod}}')
    expect(options.data).toMatchObject({
      now: 'new Date()', lastActive: 'this.cleanup()', strings: { code: '() => true', bool: 'false' }
    })
    expect(options.data).not.toHaveProperty('count')
    expect(options.data).not.toHaveProperty('skipped')
    const first = createInstance(options, { initial: 7 })
    const second = createInstance(options, { initial: 3 })
    runWeChatLifecycle(first, 'attached')
    runWeChatLifecycle(second, 'attached')
    expect(first.data.count).toBe(7)
    expect(second.data.count).toBe(3)
    runWeChatLifecycle(first, 'ready')
    runWeChatLifecycle(second, 'ready')
    expect(first.data).toMatchObject({ count: 8, fromMethod: 8, ordinary: 8, derived: 15, sum: 31, date: '1970-01-01T00:00:00.000Z' })
    expect(second.data).toMatchObject({ count: 4, fromMethod: 4, ordinary: 4, derived: 7, sum: 15 })
    expect(first.date.value.getTime()).toBe(0)
    expect(first.date.value).not.toBe(second.date.value)
    expect(first.stamp.value.getTime()).toBeGreaterThan(0)
  })

  it('writes the same executable native Page from compileFile and a project build', async () => {
    const path = 'pages/index/index'
    const input = join(root, 'src')
    const output = join(root, 'out')
    const source = join(input, path + '.vue')
    await mkdir(dirname(source), { recursive: true })
    await writeFile(source, '<template><view>{{ count }}</view></template><script setup>const count = ref(new Date(0).getUTCFullYear())</script>')
    const compiler = new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' })
    await compiler.compileFile(source)
    const single = await readRegistration(output, path, 'Page')
    const singleInstance = createInstance(single.options)
    runWeChatLifecycle(singleInstance, 'onLoad')
    expect(singleInstance.data.count).toBe(1970)
    expect(single.wxml).toContain('{{count}}')
    expect(single.js).toContain('fmp-file-runtime/pages/index/index/runtime-injection.js')
    await expect(readFile(join(output, 'app.js'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    const result = await compiler.compile()
    expect(result.errors).toEqual([])
    const project = await readRegistration(output, path, 'Page')
    const projectInstance = createInstance(project.options)
    runWeChatLifecycle(projectInstance, 'onLoad')
    expect(projectInstance.data).toEqual(singleInstance.data)
    const normalize = (js: string) => js.split('\n').filter(line => !line.startsWith('// 编译时间:'))
      .join('\n').replace('fmp-file-runtime/pages/index/index/', '')
    expect(normalize(project.js)).toEqual(normalize(single.js))

    const projectRuntime = await readFile(join(output, 'runtime-injection.js'), 'utf8')
    const projectApp = await readFile(join(output, 'app.js'), 'utf8')
    await new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' }).compileFile(source)
    expect(await readFile(join(output, 'runtime-injection.js'), 'utf8')).toBe(projectRuntime)
    expect(await readFile(join(output, 'app.js'), 'utf8')).toBe(projectApp)
  })

  it('runs deferred App initialization before the launch hook', async () => {
    const { result, output } = await compile('app', '', `
      import { ref, onMounted } from 'vue'
      const year = ref(new Date(0).getUTCFullYear())
      const launchYear = ref(0)
      onMounted(() => { launchYear.value = year.value })
    `)
    expect(result.errors).toEqual([])
    const { options, js } = await loadWeChatRegistration(output, 'app', 'App')
    expect(js).toContain('App({')
    expect(js).toContain('initialize: function() { return (new Date(0).getUTCFullYear()); }')
    const instance = { ...options }
    runWeChatLifecycle(instance, 'onLaunch', {})
    expect(instance.launchYear.value).toBe(1970)
  })

  it.each([
    { register: 'Page', path: 'pages/index/index', lifecycle: ['onLoad', 'onShow', 'onReady'] },
    { register: 'Component', path: 'components/ComputedChain', lifecycle: ['attached', 'ready'] }
  ] as const)('recomputes chained computed values in a native $register', async ({ register, path, lifecycle }) => {
    const { result, output } = await compile(path, '<view>{{ n }} {{ b }} {{ c }}</view>', `
      import { ref, computed, onMounted } from 'vue'
      const n = ref(0)
      const c = computed(() => b.value + a.value)
      const b = computed(() => a.value * 2)
      const a = computed(() => n.value + 1)
      function init() { n.value = 5 }
      function increment() { n.value++ }
      onMounted(() => { init() })
    `)
    expect(result.errors).toEqual([])
    const { options } = await readRegistration(output, path, register)
    const instance = createInstance(options)
    lifecycle.forEach(hook => runWeChatLifecycle(instance, hook))
    expect(instance.data).toMatchObject({ n: 5, a: 6, b: 12, c: 18 })
    instance.increment()
    expect(instance.data).toMatchObject({ n: 6, a: 7, b: 14, c: 21 })
    instance.increment()
    expect(instance.data).toMatchObject({ n: 7, a: 8, b: 16, c: 24 })
  })

  it('initializes reactive component state before native mounted hooks and computed getters', async () => {
    const path = 'components/ReviewCard'
    const { result, output } = await compile(path, '<view>{{ label }}</view>', `
      import { ref, computed, onMounted } from 'vue'
      const props = defineProps<{ step: number; title: string }>()
      const BASE = 10
      const count = ref(5)
      const label = computed(() => props.title + BASE)
      onMounted(() => { count.value = props.step })
    `)
    expect(result.errors).toEqual([])
    const { options } = await readRegistration(output, path, 'Component')
    options.attached = () => { throw new Error('legacy attached must not run') }
    const instance = createInstance(options, { step: 3, title: 'N' })
    runWeChatLifecycle(instance, 'attached')
    expect(instance.data).toMatchObject({ count: 5, label: 'N10' })
    runWeChatLifecycle(instance, 'ready')
    expect(instance.data).toMatchObject({ count: 3, label: 'N10' })
  })

  it('warns about dropped top-level script statements without flagging supported hooks', async () => {
    const path = 'pages/index/index'
    const { result, output } = await compile(path, '<view>{{ n }}</view>', `
      import { ref, onMounted, onLoad } from 'vue'
      const n = ref(0)
      function init() { n.value = 5 }
      init()
      onLoad(() => { n.value = 9 })
      if (true) { init() }
      onMounted(() => { n.value = 7 })
    `)
    expect(result.errors).toEqual([])
    const file = join(root, 'src', path + '.vue')
    expect(result.warnings).toEqual([
      { file, line: 6, message: '脚本降级: 已省略不支持的顶层语句 init()' },
      { file, line: 8, message: '脚本降级: 已省略不支持的顶层语句 IfStatement' }
    ])
    const { js, options } = await readRegistration(output, path, 'Page')
    result.warnings.forEach(({ message }) => expect(js).toContain(`// ${message}`))
    const instance = createInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data.n).toBe(9)
    runWeChatLifecycle(instance, 'onShow')
    runWeChatLifecycle(instance, 'onReady')
    expect(instance.data.n).toBe(7)
  })

  it('executes reactive mutations and native dataset and direct-event calls in a page', async () => {
    const path = 'pages/index/index'
    const { result, output } = await compile(path, `
      <button id="push" @click="push">push</button>
      <button id="add" @click="add(2)">add</button>
      <button id="two" @click="two(n, 'x', true, '2')">two</button>
      <button id="direct" @click="submit($event)">direct</button>
      <button id="explicit" @click="submit('done')">explicit</button>
    `, `
      import { reactive, ref, computed, watch, watchEffect } from 'vue'
      const state = reactive({ items: [{ id: 1 }] })
      const n = ref(0)
      const watched = ref(-1)
      const total = computed(() => n.value + state.items.length)
      function push() { state.items.push({ id: 2 }) }
      const add = (k: number) => { n.value += k }
      const two = (a: number, b: string, enabled: boolean, s: string) => {
        if (enabled === true && s === '2') n.value = a + b.length
      }
      function submit(payload: any) { n.value = payload.type === 'tap' ? 9 : payload === 'done' ? 10 : -1 }
      watch(n, (next) => { watched.value = next })
      watchEffect(() => {})
    `)
    expect(result.errors).toEqual([])
    expect(result.warnings).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ message: expect.stringContaining('watch/watchEffect 降级') })
    ]))
    const { options, wxml, js } = await readRegistration(output, path, 'Page')
    expect(js).not.toContain('watch/watchEffect 降级')
    expect(js).not.toContain('watch(n')
    const instance = createInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data.total).toBe(1)
    expect(instance.data.watched).toBe(-1)
    dispatchWeChatEvent(instance, wxml, '#push', 'tap')
    await Promise.resolve()
    expect(instance.data.state.items).toEqual([{ id: 1 }, { id: 2 }])
    expect(instance.data.total).toBe(2)
    dispatchWeChatEvent(instance, wxml, '#add', 'tap')
    await Promise.resolve()
    expect(instance.data.n).toBe(2)
    expect(instance.data.watched).toBe(2)
    dispatchWeChatEvent(instance, wxml, '#two', 'tap')
    await Promise.resolve()
    expect(instance.data.total).toBe(5)
    expect(instance.data.watched).toBe(3)
    dispatchWeChatEvent(instance, wxml, '#direct', 'tap')
    await Promise.resolve()
    expect(instance.data.n).toBe(9)
    expect(instance.data.watched).toBe(9)
    dispatchWeChatEvent(instance, wxml, '#explicit', 'tap')
    await Promise.resolve()
    expect(instance.data.n).toBe(10)
    expect(instance.data.watched).toBe(10)
  })

  it('lowers shallow destructuring and reports other native template degradations', async () => {
    const path = 'pages/index/index'
    const { result, output } = await compile(path, `
      <view v-for="{ id, name } in list" :key="id">{{ name }}</view>
      <button @click.prevent="submit">a</button>
      <button @click.once="submit">b</button>
      <button @click="() => submit()">c</button>
      <view :style="[base, { color }]">{{ fn(x) }}</view>
    `, `
      const list = [{ id: 1, name: 'one' }]
      const base = { padding: '1px' }
      const color = 'blue'
      function submit() {}
    `)
    expect(result.errors).toEqual([])
    for (const capability of [
      'complex v-on handler', 'non-native WXML expression'
    ]) {
      expect(result.warnings).toContainEqual({ file: join(root, 'src', path + '.vue'), message: `模板降级: ${capability}` })
    }
    const wxml = await readFile(join(output, path + '.wxml'), 'utf8')
    expect(wxml).toMatch(/wx:for="{{list}}"[^>]*wx:key="id"/)
    expect(wxml).not.toMatch(/\{\{name\}\}|\{\{base\}\}/)
    expect(wxml.match(/bind:tap/g)).toHaveLength(2)
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: join(root, 'src', path + '.vue'), line: expect.any(Number), message: expect.stringContaining('v-on.prevent')
    }))
    expect(wxml).toContain(`style="{{fmpBindings.styles([1, [[0, (base)], [2, [['color', color]]]]], true)}}"`)
    expect(wxml).toContain('{{null}}')
  })

  it('运行原生 Component 的 props 默认值、模型回写和重命名的 emit', async () => {
    const path = 'components/QuantityEditor'
    const { result, output } = await compile(path, '<view><button @tap="add">+</button>{{ quantity }}</view>', `
      const props = defineProps({
        step: Number,
        offsets: { type: Array, default: () => [-2, 1] },
        ready: Boolean
      })
      const quantity = defineModel('quantity', { type: Number, default: 2 })
      const notify = defineEmits<{ saved: [detail: { value: number }] }>()
      function add() {
        const step = props.step
        quantity.value += step
        quantity.value++
        const shadow = () => {
          const props = { step: 4 }
          const notify = (value) => value
          return notify(props.step)
        }
        notify('saved', { value: quantity.value, shadow: shadow() })
      }
    `)
    expect(result.errors).toEqual([])
    const { options, wxml, js, runtime } = await readRegistration(output, path, 'Component')
    expect(options.properties.step.type.name).toBe('Number')
    expect(options.properties.step.value).toBe(0)
    expect(options.properties.ready.type.name).toBe('Boolean')
    expect(options.properties.offsets.value).toEqual([-2, 1])
    expect(options.properties.quantity.type).toBeNull()
    expect(options.properties.quantity.value).toBe(2)
    expect(wxml).toContain('bind:tap="add"')
    expect(wxml).toMatch(/{{\s*quantity\s*}}/)
    expect(js).not.toContain('quantity.value')
    expect(js).toContain('return notify(props.step)')
    expect(runtime).not.toContain('function ref(')
    expect(Object.keys(typeof options.data === 'function' ? options.data() : options.data)).toEqual([])

    const instance = createInstance(options, { step: 3, quantity: 2 })
    options.methods.add.call(instance)
    expect(instance.data.quantity).toBe(6)
    expect(instance.triggerEvent.mock.calls).toEqual([
      ['update:quantity', 5],
      ['update:quantity', 6],
      ['saved', { value: 6, shadow: 4 }]
    ])
  })

  it('把导入别名及两次同文件 composable 调用编译为隔离的原生 Page 状态', async () => {
    const path = 'pages/index/index'
    const { result, output } = await compile(path, `
      <view><button @tap="incrementFirst">+</button>{{ first }} / {{ firstDouble }} / {{ second }}</view>
    `, `
      import { ref as signal, computed as derive } from 'vue'
      function useCounter(seed: number) {
        const count = signal(seed)
        const step = signal(2)
        const double = derive(() => count.value * 2)
        const increment = () => { count.value += step.value }
        return { count, double, increment }
      }
      const { count: first, double: firstDouble, increment } = useCounter(3)
      const { count: second, increment: incrementSecond } = useCounter(9)
      function incrementFirst() { increment() }
    `)
    expect(result.errors).toEqual([])
    const { options, wxml, js, runtime } = await readRegistration(output, path, 'Page')
    expect(js).not.toMatch(/useCounter|\bsignal\(|\bderive\(/)
    expect(runtime).toContain('function ref(')
    expect(wxml).toContain('bind:tap="incrementFirst"')
    expect(wxml).toMatch(/{{\s*firstDouble\s*}}/)
    const firstPage = createInstance(options)
    const secondPage = createInstance(options)
    options.onLoad.call(firstPage)
    options.onLoad.call(secondPage)
    expect(firstPage.data).toMatchObject({ first: 3, firstDouble: 6, second: 9 })
    options.incrementFirst.call(firstPage)
    expect(firstPage.data).toMatchObject({ first: 5, firstDouble: 10, second: 9 })
    options.incrementSecond.call(firstPage)
    expect(firstPage.data).toMatchObject({ first: 5, firstDouble: 10, second: 11 })
    expect(secondPage.data).toMatchObject({ first: 3, firstDouble: 6, second: 9 })
  })

  it('对不可静态展开的 composable 给出文件位置，不生成伪原生页面', async () => {
    const { result, output } = await compile('pages/index/index', '<view>{{ count }}</view>', `
      import { ref } from 'vue'
      function useCounter() {
        const count = ref(Date.now())
        return { count }
      }
      const { count } = useCounter()
    `)
    expect(result.stats.failed).toBe(1)
    expect(JSON.stringify(result.errors)).toMatch(/index\.vue:\d+: 无法静态编译 composable/)
    await expect(readFile(join(output, 'pages/index/index.js'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('applies standalone withDefaults to native properties', async () => {
    const path = 'components/DefaultTag'
    const { result, output } = await compile(path, '<view>{{ type }} {{ round }}</view>', `
      withDefaults(defineProps<{ type?: string; round?: boolean; items?: string[] }>(), {
        type: 'default', round: true, items: () => ['a']
      })
    `)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options, js } = await readRegistration(output, path, 'Component')
    expect(options.properties.type.value).toBe('default')
    expect(options.properties.round.value).toBe(true)
    expect(options.properties.items.value).toEqual(['a'])
    expect(js).not.toMatch(/withDefaults|defineProps/)
  })

  it('保留原生 data、响应式初始值和 props 默认值中的字符串类型', async () => {
    const path = 'components/LiteralData'
    const { result, output } = await compile(path, '<view>{{ text }} {{ flag }} {{ label }}</view>', `
      import { ref, reactive } from 'vue'
      const text = 'true'
      const flag = ref('false')
      const formatter = '() => 1'
      const nested = reactive({ 'dash-key': ['42', '[1]', 'new Date()', 'String'], '01': 'null' })
      const actual = [true, false, 42, null]
      defineProps({ label: { type: String, default: 'true' } })
    `)
    expect(result.errors).toEqual([])
    const { options } = await readRegistration(output, path, 'Component')
    expect(options.data).toEqual({
      text: 'true', flag: 'false', formatter: '() => 1',
      nested: { 'dash-key': ['42', '[1]', 'new Date()', 'String'], '01': 'null' },
      actual: [true, false, 42, null]
    })
    expect(options.properties.label.type.name).toBe('String')
    expect(options.properties.label.value).toBe('true')
    const instance = createInstance(options)
    runWeChatLifecycle(instance, 'attached')
    expect(instance.flag.value).toBe('false')
    expect(instance.nested['dash-key'][0]).toBe('42')
  })
})
