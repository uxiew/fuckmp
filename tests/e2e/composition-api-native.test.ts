/**
 * Vue 3.5 Composition API 原生映射端到端与 Node VM 运行期验证测试：
 * - watch / watchEffect / watchPostEffect / watchSyncEffect / onWatcherCleanup / stop / onUnload / detached / observers
 * - 静态父子组件范围的 provide / inject（含默认值与响应式透传）
 * - 跨文件本地 composable 模块静态展开
 * - shallowRef / toRef / toRefs / readonly / unref / toValue / isRef / markRaw / toRaw / nextTick
 * - 不支持 Composition API 的显式 warning 降级边界
 */

import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { logger } from '@/utils/index.js'
import { parse } from '@babel/parser'
import { VISITOR_KEYS, type Node } from '@babel/types'
import { checkAndRemoveCliProject } from '../helpers/cli-output.js'
import {
  createWeChatInstance,
  dispatchWeChatEvent,
  flushWeChatWatchers,
  linkWeChatRelations,
  loadWeChatRegistration,
  runWeChatLifecycle,
  setWeChatProperties
} from '../helpers/native-wechat.js'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => checkAndRemoveCliProject(dir, ['dist', 'cli-dist'])))
})

it('keeps setup let writes in the instance when a watcher calls a helper', async () => {
  const { output, result } = await createTempProject({
    'pages/watch.vue': `<template><button @tap="increment">{{ record }}</button></template>
<script setup>
import { ref, watch } from 'vue'
const source = ref(0)
let record = ''
function stamp(s) { record += s }
watch(source, n => stamp(n + ';'), { immediate: true })
function increment() { source.value++ }
</script>`
  })
  expect(result.errors).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/watch', 'Page')
  expect(page.js).toContain('this._fmpWritableSetup.record += s')
  expect(page.wxml).toContain('{{record}}')
  const instance = createWeChatInstance(page.options)
  runWeChatLifecycle(instance, 'onLoad')
  expect(instance.data.record).toBe('0;')
  dispatchWeChatEvent(instance, page.wxml, 'button', 'tap')
  await flushWeChatWatchers(instance)
  expect(instance.data.record).toBe('0;1;')
  const fresh = createWeChatInstance(page.options)
  runWeChatLifecycle(fresh, 'onLoad')
  expect(fresh.data.record).toBe('0;')
})

it('reads unreassigned setup let and var bindings and publishes in-place mutations', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><button @tap="update">{{ seen }} {{ list }}</button></template>
<script setup>
import { ref } from 'vue'
let step = 2
var list = [1]
const seen = ref('')
function update() { seen.value = String(step); list.push(step) }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(page.wxml).toContain('{{seen}} {{list}}')
  const first = createWeChatInstance(page.options)
  const second = createWeChatInstance(page.options)
  const setData = first.setData
  runWeChatLifecycle(first, 'onLoad')
  runWeChatLifecycle(second, 'onLoad')
  await flushWeChatWatchers()
  setData.mockClear()
  dispatchWeChatEvent(first, page.wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(setData).toHaveBeenCalledWith(expect.objectContaining({ list: [1, 2] }), expect.any(Function))
  expect(first.viewData).toMatchObject({ seen: '2', list: [1, 2] })
  expect(second.data).toMatchObject({ seen: '', list: [1] })
})

it('keeps setup object aliases identical and updates their views after in-place mutations', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><view>
<button id="alias" @tap="alias">{{ same }} {{ list }} {{ cur }}</button>
<button id="replace" @tap="replace">{{ fixed.items }}</button>
</view></template>
<script setup>
import { ref } from 'vue'
let list = [1]
let cur = null
const fixed = { items: [3] }
const same = ref(false)
function alias() { cur = list; same.value = cur === list; cur.push(2) }
function replace() {
  const saved = cur
  list = [9]
  saved.push(4)
  fixed.items.push(5)
}
</script>`
  })
  expect(result.errors).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const first = createWeChatInstance(page.options)
  const second = createWeChatInstance(page.options)
  runWeChatLifecycle(first, 'onLoad')
  runWeChatLifecycle(second, 'onLoad')
  dispatchWeChatEvent(first, page.wxml, '#alias', 'tap')
  await flushWeChatWatchers()
  expect(first.viewData).toMatchObject({ same: true, list: [1, 2], cur: [1, 2] })
  dispatchWeChatEvent(first, page.wxml, '#replace', 'tap')
  await flushWeChatWatchers()
  expect(first.viewData).toMatchObject({ list: [9], cur: [1, 2, 4], fixed: { items: [3, 5] } })
  expect(second.viewData).toMatchObject({ same: false, list: [1], cur: null, fixed: { items: [3] } })
})

it('publishes setup mutations through aliases in initializer containers', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><view>
<button id="increment" @tap="increment">{{ a.n }} {{ c[0].n }} {{ nested.item.n }} {{ same }}</button>
<button id="replace" @tap="replace">Replace alias</button>
</view></template>
<script setup>
const a = { n: 0 }
let c = [a]
const nested = { item: c[0] }
let same = false
function increment() { a.n++; same = a === c[0] && a === nested.item }
function replace() { c = [{ n: 7 }]; increment() }
</script>`
  })
  expect(result.errors).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const first = createWeChatInstance(page.options)
  const second = createWeChatInstance(page.options)
  const setData = first.setData
  runWeChatLifecycle(first, 'onLoad')
  runWeChatLifecycle(second, 'onLoad')
  await flushWeChatWatchers()
  setData.mockClear()
  dispatchWeChatEvent(first, page.wxml, '#increment', 'tap')
  await flushWeChatWatchers()
  expect(first.viewData).toMatchObject({ a: { n: 1 }, c: [{ n: 1 }], nested: { item: { n: 1 } }, same: true })
  expect(setData).toHaveBeenCalledTimes(1)
  dispatchWeChatEvent(first, page.wxml, '#replace', 'tap')
  await flushWeChatWatchers()
  expect(first.viewData).toMatchObject({ a: { n: 2 }, c: [{ n: 7 }], nested: { item: { n: 2 } }, same: false })
  expect(second.viewData).toMatchObject({ a: { n: 0 }, c: [{ n: 0 }], nested: { item: { n: 0 } }, same: false })
})

it('runs CLI output for writable setup bindings without any Vue reactivity APIs', async () => {
  const { root, src } = await createTempProject({
    'pages/index.vue': `<template><button @tap="tap">{{ cfg.a }} {{ step }}</button></template>
<script setup>
const cfg = { a: 1 }
let step = 2
function tap() { cfg.a += step; step++ }
</script>`
  })
  const output = join(root, 'cli-dist')
  const cli = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'build',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ], { encoding: 'utf8', timeout: 10_000 })
  expect(cli.error).toBeUndefined()
  expect(cli.status, cli.stderr).toBe(0)
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(page.options)
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ cfg: { a: 1 }, step: 2 })
  dispatchWeChatEvent(instance, page.wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ cfg: { a: 3 }, step: 3 })
})

it('runs callable setup object literals once per Page in CLI output without Vue reactivity APIs', async () => {
  const { result, root, src } = await createTempProject({
    'pages/index.vue': `<template><button @tap="tap">{{ cfg.n }}|{{ api.n }}|{{ api.v[0] }}|{{ api.iife }}|{{ evaluations }}</button></template>
<script setup lang="ts">
let evaluations = 0
function seed() { evaluations++; return 1 }
const api = {
  n: seed(),
  v: [1].map((n: number) => n + 1),
  iife: (() => 2)(),
  inc: () => ++cfg.n,
  update() { this.n++ },
  nested: { run: function () { const cfg = { n: 7 }; return cfg.n } }
}
const cfg = { n: 0 }
function tap() { api.inc(); api.update(); cfg.n += api.nested.run() }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const output = join(root, 'cli-dist')
  const cli = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'build',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ], { encoding: 'utf8', timeout: 10_000 })
  expect(cli.error).toBeUndefined()
  expect(cli.status, cli.stderr).toBe(0)
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(page.wxml).toContain('{{api.v[0]}}')
  const first = createWeChatInstance(page.options)
  const second = createWeChatInstance(page.options)
  const setData = first.setData
  runWeChatLifecycle(first, 'onLoad')
  runWeChatLifecycle(second, 'onLoad')
  await flushWeChatWatchers()
  const initial = { cfg: { n: 0 }, api: { n: 1, v: [2], iife: 2, nested: {} }, evaluations: 1 }
  expect(first.viewData).toMatchObject(initial)
  expect(first.viewData.api).toEqual(initial.api)
  setData.mockClear()

  dispatchWeChatEvent(first, page.wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(first.viewData).toMatchObject({ cfg: { n: 8 }, api: { n: 2, v: [2], iife: 2 }, evaluations: 1 })
  expect(setData).toHaveBeenCalledTimes(1)
  expect(second.viewData).toMatchObject(initial)
})

it('preserves reactive captures in ordinary setup object methods', async () => {
  const { result, output } = await createTempProject({
    'pages/index.vue': `<template><button @tap="tap">{{ api.n }}|{{ counter }}</button></template>
<script setup>
import { ref } from 'vue'
const counter = ref(5)
const api = { n: 0, inc: function () { this.n++; counter.value++ } }
function tap() { api.inc() }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(page.options)
  runWeChatLifecycle(instance, 'onLoad')
  dispatchWeChatEvent(instance, page.wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ api: { n: 1 }, counter: 6 })
})

it('links utility imports and native globals in callable setup literals in CLI output', async () => {
  const { root, src, result } = await createTempProject({
    'utils/step.ts': 'export const step = 2',
    'utils/fmt.ts': `import { step } from './step'
export const BASE = '/base'
export function fmt(n: number) { return n * step }
export default 'prefix'`,
    'pages/index.vue': `<template><button @tap="tap">{{ api.title }}|{{ api.url }}|{{ value }}</button></template>
<script setup lang="ts">
import prefix, { fmt as format, BASE } from '../utils/fmt'
import * as util from '../utils/fmt'
const unusedHandlers = { a: () => format(1) }
const api = {
  title: format(1),
  url: BASE + '/a',
  show: (n: number) => format(n),
  enc: (s: string) => encodeURIComponent(s)
}
const hooks = [() => util.fmt(3), () => prefix] as const
let value = ''
function tap() { value = hooks[1]() + ':' + api.show(hooks[0]()) + ':' + api.enc('a b') }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const output = join(root, 'cli-dist')
  const cli = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'build',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ], { encoding: 'utf8', timeout: 10_000 })
  expect(cli.error).toBeUndefined()
  expect(cli.status, cli.stderr || cli.stdout).toBe(0)
  const js = join(output, 'pages/index.js')
  const register = vi.fn()
  runInNewContext(await readFile(js, 'utf8'), { Page: register, require: createRequire(js) })
  expect(register).toHaveBeenCalledTimes(1)
  const options = register.mock.calls[0]![0]
  const wxml = await readFile(join(output, 'pages/index.wxml'), 'utf8')
  const first = createWeChatInstance(options)
  const second = createWeChatInstance(options)
  const setData = first.setData
  runWeChatLifecycle(first, 'onLoad')
  runWeChatLifecycle(second, 'onLoad')
  await flushWeChatWatchers()
  expect(first.viewData).toMatchObject({ api: { title: 2, url: '/base/a' }, value: '' })
  expect(first.viewData.api).toEqual({ title: 2, url: '/base/a' })
  expect(first.viewData.hooks).toEqual([null, null])
  setData.mockClear()
  dispatchWeChatEvent(first, wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(first.viewData.value).toBe('prefix:12:a%20b')
  expect(setData).toHaveBeenCalledTimes(1)
  expect(second.viewData.value).toBe('')
})

it('loads JSON and observes live imports in setup, handlers, computed and watch in CLI output', async () => {
  const { root, src, result } = await createTempProject({
    'utils/conf.json': '{"a":7,"x-y":2}',
    'utils/store.ts': `export let n = 0
export function bump() { 'use strict'; if (this !== undefined) throw new Error('unexpected receiver'); n++ }
export const format = (n: number) => n * 3
export const multiply = (n: number) => n * 2
export const label = (n: number) => '#' + n`,
    'pages/index.vue': `<template><button @tap="tap">{{ banner }}|{{ total }}|{{ out }}|{{ watched }}</button></template>
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import conf, { a as factor, a as unusedFactor, 'x-y' as offset } from '../utils/conf.json'
import { bump, n, format, multiply, label } from '../utils/store'
const api = { json: () => conf.a, read: () => n, native: typeof window === 'undefined' }
const banner = format(factor) + offset
const count = ref(0)
const total = computed(() => multiply(count.value))
const watched = ref('')
watch(count, value => { watched.value = label(value) })
const out = ref('')
function tap() { bump(); count.value++; out.value = api.json() + ':' + api.read() + ':' + api.native }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([expect.objectContaining({ message: expect.stringContaining('computed total 无法提取完整静态依赖') })])
  const output = join(root, 'cli-dist')
  const cli = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'build',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ], { encoding: 'utf8', timeout: 10_000 })
  expect(cli.error).toBeUndefined()
  expect(cli.status, cli.stderr || cli.stdout).toBe(0)
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ banner: 23, out: '', total: 0, watched: '' })
  for (const n of [1, 2]) {
    dispatchWeChatEvent(instance, wxml, 'button', 'tap')
    await flushWeChatWatchers()
    expect(instance.viewData).toMatchObject({ out: '7:' + n + ':true', total: n * 2, watched: '#' + n })
  }
})

it('reports an unresolved setup module at its SFC import line', async () => {
  const { result } = await createTempProject({
    'pages/index.vue': `<template><button @tap="tap">{{ out }}</button></template>
<script setup>
import { format } from '../utils/missing'
let out = ''
function tap() { out = format(1) }
</script>`
  })
  expect(result.errors.map(error => error.message)).toEqual([
    expect.stringMatching(/pages\/index\.vue:3: setup 导入不能生成原生模块：Could not resolve "\.\.\/utils\/missing"/)
  ])
})

it('rebuilds only the consumers of changed direct and transitive setup modules in CLI dev', async () => {
  const consumer = `<template><button @tap="tap">{{ out }}</button></template>
<script setup>
import { fmt } from '../utils/fmt'
let out = ''
function tap() { out = fmt() }
</script>`
  const { root, src } = await createTempProject({
    'utils/step.ts': 'export const step = "initialStep"',
    'utils/fmt.ts': 'import { step } from "./step"; export const fmt = () => "initialFmt" + step',
    'pages/index.vue': consumer,
    'pages/other.vue': consumer,
    'pages/unrelated.vue': '<template><view>unrelated</view></template>'
  })
  const output = join(root, 'cli-dist')
  const dev = spawn(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'dev',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ])
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  const exited = once(dev, 'exit')
  try {
    await vi.waitFor(async () => {
      expect(await readFile(join(output, 'pages/other.js'), 'utf8')).toContain('__fmp_setup')
      expect(await readFile(join(output, 'pages/unrelated.js'), 'utf8')).toContain('Page(')
      for (const page of ['index', 'other', 'unrelated']) {
        expect(logs).toMatch(new RegExp('新文件编译完成:[^\\n]*/pages/' + page + '\\.vue'))
      }
    }, { timeout: 6_000 })
    for (const [file, source] of [
      ['fmt.ts', 'import { step } from "./step"; export const fmt = () => "updatedFmt" + step'],
      ['step.ts', 'export const step = "updatedStep"']
    ] as const) {
      const start = logs.length
      await writeFile(join(src, 'utils', file), source)
      await vi.waitFor(() =>
        expect(logs.slice(start)).toContain('setup 模块引用方重新编译完成:'), { timeout: 5_000 })
      expect(logs.slice(start)).toContain('/pages/index.vue')
      expect(logs.slice(start)).toContain('/pages/other.vue')
      expect(logs.slice(start)).not.toContain('/pages/unrelated.vue')
    }
    const js = join(output, 'pages/index.js')
    const register = vi.fn()
    runInNewContext(await readFile(js, 'utf8'), { Page: register, require: createRequire(js) })
    const instance = createWeChatInstance(register.mock.calls[0]![0])
    runWeChatLifecycle(instance, 'onLoad')
    dispatchWeChatEvent(instance, await readFile(join(output, 'pages/index.wxml'), 'utf8'), 'button', 'tap')
    await flushWeChatWatchers()
    expect(instance.viewData.out).toBe('updatedFmtupdatedStep')
  } finally {
    dev.kill()
    await exited
  }
}, 20_000)

it('rebuilds only consumers of an edited composable in CLI dev without a linked utility module', async () => {
  const page = `<template><button @tap="tap">{{ out }}</button></template>
<script setup>
import { useCounter } from '../composables/counter'
const { out, tap } = useCounter()
</script>`
  const composable = (increment: number) => `import { ref } from 'vue'
export function useCounter() {
  const out = ref(1)
  function tap() { out.value += ${increment} }
  return { out, tap }
}`
  const { root, src } = await createTempProject({
    'composables/counter.ts': composable(2),
    'pages/index.vue': page,
    'pages/other.vue': page,
    'pages/unrelated.vue': '<template><view>unrelated</view></template>'
  })
  const output = join(root, 'cli-dist')
  const dev = spawn(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'dev',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ])
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  const exited = once(dev, 'exit')
  const source = join(src, 'composables/counter.ts')
  try {
    await vi.waitFor(() => {
      for (const name of ['index', 'other', 'unrelated']) {
        expect(logs).toMatch(new RegExp('新文件编译完成:[^\\n]*/pages/' + name + '\\.vue'))
      }
    }, { timeout: 6_000 })
    const js = join(output, 'pages/index.js')
    const initialJs = await readFile(js, 'utf8')
    expect(initialJs).not.toContain('__fmp_setup')
    const start = logs.length
    await writeFile(source, composable(5))
    await vi.waitFor(() => expect(logs.slice(start)).toContain('setup 模块引用方重新编译完成: ' + source), { timeout: 5_000 })
    expect(logs.slice(start)).toContain('/pages/index.vue')
    expect(logs.slice(start)).toContain('/pages/other.vue')
    expect(logs.slice(start)).not.toContain('/pages/unrelated.vue')
    for (const route of ['pages/index', 'pages/other']) {
      const { options, wxml, js: changed } = await loadWeChatRegistration(output, route, 'Page')
      expect(changed).not.toContain('__fmp_setup')
      const instance = createWeChatInstance(options)
      runWeChatLifecycle(instance, 'onLoad')
      dispatchWeChatEvent(instance, wxml, 'button', 'tap')
      await flushWeChatWatchers()
      expect(instance.viewData.out).toBe(6)
    }
  } finally {
    dev.kill()
    await exited
  }
}, 20_000)

it('refreshes raw aliases in callable setup objects without detaching their live state', async () => {
  const { result, output } = await createTempProject({
    'pages/index.vue': `<template><view>
<button id="raw" @tap="mutateRaw">{{ api.raw.n }}|{{ raw.n }}|{{ holder[0].n }}</button>
<button id="publish" @tap="publish">{{ tick }}|{{ api.n }}|{{ same }}</button>
</view></template>
<script setup>
import { markRaw, ref } from 'vue'
const raw = markRaw({ n: 0 })
const api = {
  raw,
  n: [1].map(n => n + 1)[0],
  inc: () => ++raw.n,
  update() { this.n++ }
}
const holder = [raw]
const tick = ref(0)
let same = false
function mutateRaw() { api.inc() }
function publish() { tick.value++; api.update(); same = api.raw === raw && holder[0] === raw }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const first = createWeChatInstance(page.options)
  const second = createWeChatInstance(page.options)
  const setData = first.setData
  runWeChatLifecycle(first, 'onLoad')
  runWeChatLifecycle(second, 'onLoad')
  await flushWeChatWatchers()

  for (const n of [1, 2]) {
    setData.mockClear()
    dispatchWeChatEvent(first, page.wxml, '#raw', 'tap')
    await flushWeChatWatchers()
    expect(setData).not.toHaveBeenCalled()
    expect(first.viewData.api.raw.n).toBe(n - 1)
    dispatchWeChatEvent(first, page.wxml, '#publish', 'tap')
    await flushWeChatWatchers()
    expect(setData).toHaveBeenCalledTimes(1)
    expect(first.viewData).toMatchObject({
      api: { raw: { n }, n: n + 2 }, raw: { n }, holder: [{ n }], same: true, tick: n
    })
    expect(first.viewData.api).not.toHaveProperty('inc')
    expect(first.viewData.api).not.toHaveProperty('update')
  }
  expect(second.viewData).toMatchObject({
    api: { raw: { n: 0 }, n: 2 }, raw: { n: 0 }, holder: [{ n: 0 }], same: false, tick: 0
  })
})

it('diagnoses a non-native setup object call at the source line', async () => {
  const { result } = await createTempProject({
    'pages/index.vue': `<template><view>{{ api.n }}</view></template>
<script setup>
const api = { n: window.parseInt('1') }
</script>`
  })
  expect(result.errors.map(error => error.message)).toEqual([
    expect.stringMatching(/pages\/index\.vue:3: .*setup 字面量初始化无法访问 window.*已映射的 setup 绑定/)
  ])
})

it('publishes and serializes a setup list once for a burst of in-place mutations', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><button @tap="fill">{{ items.length }}</button></template>
<script setup>
const items = [0]
function fill() { for (let i = 1; i <= 3000; i++) items.push(i) }
</script>`
  })
  expect(result.errors).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(page.options)
  const setData = instance.setData
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  const readFirst = vi.fn(() => 0)
  Object.defineProperty(instance.data.items, '0', { get: readFirst, configurable: true })
  setData.mockClear()
  dispatchWeChatEvent(instance, page.wxml, 'button', 'tap')
  expect(setData).not.toHaveBeenCalled()
  expect(readFirst).not.toHaveBeenCalled()
  await flushWeChatWatchers()
  expect(setData).toHaveBeenCalledTimes(1)
  expect(readFirst).toHaveBeenCalledTimes(1)
  expect(instance.viewData.items).toEqual(Array.from({ length: 3001 }, (_, index) => index))
})

it('strips setup cycles from both batched native payloads and the data mirror', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><view>
<button id="link" @tap="link">{{ o.n }}</button>
<button id="verify" @tap="verify">{{ linked }}</button>
</view></template>
<script setup>
let o = { n: 0 }
let linked = false
function link() { o.self = o; o.n++ }
function verify() { linked = o.self === o }
</script>`
  })
  expect(result.errors).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(page.options)
  const setData = instance.setData
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  setData.mockClear()
  dispatchWeChatEvent(instance, page.wxml, '#link', 'tap')
  await flushWeChatWatchers()
  expect(setData).toHaveBeenCalledTimes(1)
  expect(setData).toHaveBeenCalledWith({ o: { n: 1 } }, expect.any(Function))
  expect(JSON.parse(JSON.stringify(instance.data.o))).toEqual({ n: 1 })
  expect(instance.viewData.o).toEqual({ n: 1 })
  dispatchWeChatEvent(instance, page.wxml, '#verify', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData.linked).toBe(true)
})

it('keeps an object used as a ref initializer shared until the ref is replaced', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><view>
<button id="update" @tap="update">{{ o.n }} {{ r.n }} {{ seen }}</button>
<button id="reverse" @tap="reverse">Mutate through ref</button>
<button id="replace" @tap="replace">Replace ref</button>
</view></template>
<script setup>
import { ref } from 'vue'
const o = { n: 1 }
const r = ref(o)
let seen = 0
function update() { o.n++; seen = r.value.n }
function reverse() { r.value.n++ }
function replace() { r.value = { n: 9 }; o.n++ }
</script>`
  })
  expect(result.errors).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(page.options)
  runWeChatLifecycle(instance, 'onLoad')
  dispatchWeChatEvent(instance, page.wxml, '#update', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ o: { n: 2 }, r: { n: 2 }, seen: 2 })
  dispatchWeChatEvent(instance, page.wxml, '#reverse', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ o: { n: 3 }, r: { n: 3 } })
  dispatchWeChatEvent(instance, page.wxml, '#replace', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ o: { n: 4 }, r: { n: 9 } })
})

it('reports setup classes before emitted handlers can reference a missing constructor', async () => {
  const { result, src, output } = await createTempProject({
    'pages/index.vue': `<template><button @tap="open">Open</button></template>
<script setup>
class Box {}
function open() { return new Box() }
</script>`
  })
  expect(result.errors.map(error => error.message)).toEqual([
    expect.stringMatching(/pages\/index\.vue:3: .*顶层类声明 Box.*工厂函数/)
  ])
  const cli = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'build',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ], { encoding: 'utf8', timeout: 10_000 })
  expect(cli.error).toBeUndefined()
  expect(cli.status).toBe(1)
  expect((cli.stdout + cli.stderr).split('\n').filter(line => line.includes('顶层类声明 Box'))).toEqual([
    expect.stringContaining(result.errors[0]!.message)
  ])
})

it('reports self-referential setup object methods before emitting handlers', async () => {
  const { result } = await createTempProject({
    'pages/index.vue': `<template><button @tap="tap">{{ api.n }}</button></template>
<script setup>
const api = {
  n: 0,
  inc() { return ++api.n }
}
function tap() { api.inc() }
</script>`
  })
  expect(result.errors.map(error => error.message)).toEqual([
    expect.stringMatching(/pages\/index\.vue:5: .*对象方法引用自身的 setup 绑定 api.*setup 顶层函数/)
  ])
})

it.each([
  ['arrow', 'inc: () => ++api.n', 'api.inc()'],
  ['nested function expression', 'nested: [{ inc: (function () { return ++api.n }) as () => number }]', 'api.nested[0].inc()'],
  ['nested callback', 'inc: () => ({ run() { return ++api.n } }).run()', 'api.inc()']
])('reports self-referential setup object %s properties', async (_kind, property, call) => {
  const { result } = await createTempProject({
    'pages/index.vue': `<template><button @tap="tap">{{ api.n }}</button></template>
<script setup lang="ts">
const api = {
  n: 1,
  ${property}
}
function tap() { ${call} }
</script>`
  })
  expect(result.errors.map(error => error.message)).toEqual([
    expect.stringMatching(/pages\/index\.vue:5: .*对象方法引用自身的 setup 绑定 api.*setup 顶层函数/)
  ])
})

it('publishes only top-level writes from a shallowReactive setup binding', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><view>
<button id="mutate" @tap="mutate">{{ state.child.n }}</button>
<button id="replace" @tap="replace">Replace</button>
</view></template>
<script setup>
import { shallowReactive as shallow } from 'vue'
const seed = 0
const state = shallow({ child: { n: seed } })
function mutate() { state.child.n++ }
function replace() { state.child = { n: state.child.n + 1 } }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const first = createWeChatInstance(page.options)
  const second = createWeChatInstance(page.options)
  const setData = first.setData
  runWeChatLifecycle(first, 'onLoad')
  runWeChatLifecycle(second, 'onLoad')
  await flushWeChatWatchers()
  expect(first.viewData.state).toEqual({ child: { n: 0 } })
  setData.mockClear()
  dispatchWeChatEvent(first, page.wxml, '#mutate', 'tap')
  await flushWeChatWatchers()
  expect(setData).not.toHaveBeenCalled()
  expect(first.viewData.state).toEqual({ child: { n: 0 } })
  dispatchWeChatEvent(first, page.wxml, '#replace', 'tap')
  await flushWeChatWatchers()
  expect(setData).toHaveBeenCalledTimes(1)
  expect(first.viewData.state).toEqual({ child: { n: 2 } })
  expect(second.viewData.state).toEqual({ child: { n: 0 } })
})

it.each([
  ['effectScope', "import { effectScope } from 'vue'", 'const scope = effectScope()',
    'scope.run(() => {})\nfunction tap() { scope.stop() }', /watch \/ watchEffect/],
  ['defineSlots', '', 'const slots = defineSlots<{ default(): unknown }>()',
    'function tap() { return !!slots.default }', /静态 <slot>/]
])('rejects runtime %s usage at the source line', async (api, imports, declaration, body, alternative) => {
  const { result } = await createTempProject({
    'pages/index.vue': `<template><button @tap="tap">Run</button></template>
<script setup lang="ts">
${imports}
${declaration}
${body}
</script>`
  })
  expect(result.errors).toHaveLength(1)
  const message = result.errors[0]!.message
  expect(message).toMatch(/pages\/index\.vue:4:/)
  expect(message).toContain(api)
  expect(message).toMatch(alternative)
})

it('links a Symbol injection of readonly ref without emitting a bare consumer binding', async () => {
  const { output, result } = await createTempProject({
    'count-key.ts': "export const countKey = Symbol('count')",
    'pages/provide.vue': `<template><view><button @tap="increment">Increment</button><Injected /></view></template>
<script setup>
import { readonly, ref, provide } from 'vue'
import { countKey } from '../count-key'
import Injected from '../components/Injected.vue'
const count = ref(0)
provide(countKey, readonly(count))
function increment() { count.value++ }
</script>`,
    'components/Injected.vue': `<template>
  <view>
    <text>injected:{{ count }} readonly:{{ readOnly }}</text>
    <button @tap="mutate">Try mutation</button>
  </view>
</template>
<script setup lang="ts">
import { inject, isReadonly, ref } from 'vue'
import { countKey } from '../count-key'
const count = inject(countKey, ref(-1))
const readOnly = isReadonly(count)
const seen = ref(false)
function tryIncrement(target) { target.value++ }
function getTarget(target) { return target }
function mutate() {
  seen.value = readOnly && isReadonly(count)
  tryIncrement(getTarget(count))
  const target = count
  tryIncrement(getTarget(target))
}
</script>`
  })
  expect(result.errors).toEqual([])
  const parent = await loadWeChatRegistration(output, 'pages/provide', 'Page')
  const child = await loadWeChatRegistration(output, 'components/Injected', 'Component')
  expect(parent.wxml).toContain('fmp-inject=')
  expect(child.wxml).toContain('readonly:{{readOnly}}')
  expect(child.js).not.toMatch(/(?<![.\w])count\.value/)
  const page = createWeChatInstance(parent.options)
  const instance = createWeChatInstance(child.options)
  runWeChatLifecycle(page, 'onLoad')
  runWeChatLifecycle(instance, 'attached')
  expect(instance.data).toMatchObject({ count: -1, readOnly: false })
  setWeChatProperties(instance, { fmpInject: readInjectionPacket(parent.wxml, page.data) })
  expect(instance.data).toMatchObject({ count: 0, readOnly: true })
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ count: 0, readOnly: true })
  dispatchWeChatEvent(page, parent.wxml, 'button', 'tap')
  setWeChatProperties(instance, { fmpInject: readInjectionPacket(parent.wxml, page.data) })
  expect(instance.data.count).toBe(1)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    dispatchWeChatEvent(instance, child.wxml, 'button', 'tap')
    expect(warn.mock.calls.filter(([message]) => String(message).includes('只读'))).toHaveLength(2)
    await flushWeChatWatchers()
    expect(instance.viewData).toMatchObject({ count: 1, readOnly: true, seen: true })
  } finally {
    warn.mockRestore()
  }
})

it('keeps a ref fallback usable when an injection key cannot be resolved', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><Injected /></template>
<script setup>import Injected from '../components/Injected.vue'</script>`,
    'components/Injected.vue': `<template><button @tap="mutate">{{ count }} {{ seen }}</button></template>
<script setup>
import { inject, ref } from 'vue'
let countKey = Symbol('count')
const count = inject(countKey, ref(-1))
const seen = ref(0)
function mutate() { count.value++; seen.value = count.value }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ file: expect.stringMatching(/Injected\.vue$/), line: 5, message: expect.stringContaining('使用默认值') })
  ]))
  const child = await loadWeChatRegistration(output, 'components/Injected', 'Component')
  expect(child.js).toContain('__fmpComposition.readInject(this, null,')
  expect(child.js).not.toMatch(/(?<![.\w])count\.value/)
  const instance = createWeChatInstance(child.options)
  runWeChatLifecycle(instance, 'attached')
  expect(instance.data.count).toBe(-1)
  dispatchWeChatEvent(instance, child.wxml, 'button', 'tap')
  expect(instance.data).toMatchObject({ count: -1, seen: -1 })
})

it('runs inline ref injection defaults on attach before a readonly reactive provider is linked', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><Injected /></template>
<script setup>
import { provide, reactive, readonly } from 'vue'
import Injected from '../components/Injected.vue'
const state = reactive({ n: 7 })
provide('state', readonly(state))
</script>`,
    'components/Injected.vue': `<template><button @tap="read">{{ count }} {{ fallback }} {{ seen }}</button></template>
<script setup>
import { inject, ref as makeRef, shallowRef } from 'vue'
const count = inject('state', () => makeRef(3), true)
let key = Symbol('dynamic')
const fallback = inject(key, function () { return shallowRef(4) }, true)
const seen = makeRef(0)
function read() { seen.value = count.value + fallback.value }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).not.toContainEqual(expect.objectContaining({
    file: expect.stringMatching(/pages\/index\.vue$/), line: 6,
    message: expect.stringMatching(/无法保留.*只读代理.*computed/)
  }))
  const parent = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(parent.wxml).toContain('fmp-inject=')
  const child = await loadWeChatRegistration(output, 'components/Injected', 'Component')
  const instance = createWeChatInstance(child.options)
  runWeChatLifecycle(instance, 'attached')
  expect(instance.data).toMatchObject({ count: 3, fallback: 4 })
  dispatchWeChatEvent(instance, child.wxml, 'button', 'tap')
  expect(instance.data.seen).toBe(7)
})

it.each([
  ['reactive', '', '() => reactive({ n: 3 })', 'fallback.n', 3],
  ['computed', '', '() => computed(() => 3)', 'fallback.value', 3],
  ['nested callback', '', '() => ({ value: [1].map(() => ref(4))[0].value })', 'fallback.value', 4],
  ['named factory', 'function make() { return ref(3) }', 'make', 'fallback.value', 3],
  ['named helper and namespace API', "import * as Vue from 'vue'; function make() { return Vue.ref(7) }", '() => make()', 'fallback.value', 7],
  ['another injection', "const seed = inject('seed', ref(8))", '() => computed(() => seed.value + 1)', 'fallback.value', 9],
  ['factory helpers', 'const make = () => { const source = reactive({ n: 5 }); const n = toRef(source, "n"); source.n++; return readonly(shallowRef(n.value)) }', 'make', 'fallback.value', 6]
])('executes a %s injection default in native Page and Component JS', async (_, declaration, factory, read, value) => {
  const script = `
import { inject, ref, reactive, computed, readonly, shallowRef, toRef } from 'vue'
${declaration}
const fallback = inject('missing', ${factory}, true)
const seen = ref(0)
function inspect() { seen.value = ${read} }
`
  const template = '<template><button @tap="inspect">{{ seen }}</button></template>'
  const { output, result } = await createTempProject({
    'pages/index.vue': `${template.replace('</template>', '<Injected /></template>')}<script setup>
import Injected from '../components/Injected.vue'
${script}</script>`,
    'components/Injected.vue': `${template}<script setup>${script}</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  for (const [path, kind, mount] of [
    ['pages/index', 'Page', 'onLoad'],
    ['components/Injected', 'Component', 'attached']
  ] as const) {
    const entry = await loadWeChatRegistration(output, path, kind)
    const instance = createWeChatInstance(entry.options)
    runWeChatLifecycle(instance, mount)
    dispatchWeChatEvent(instance, entry.wxml, 'button', 'tap')
    expect(instance.data.seen).toBe(value)
  }
})

it('refreshes reactive and computed injection defaults in each native instance', async () => {
  const template = `<template><view>
<button id="mutate" @tap="mutate">{{ state.n }} {{ derived }} {{ count }}</button>
<button id="add" @tap="add">{{ local }}</button>
</view></template>`
  const script = `import { inject, ref, reactive, computed } from 'vue'
const local = ref(2)
const state = inject('state', () => reactive({ n: 3 }), true)
const count = inject('count', () => computed(() => local.value * 2), true)
const derived = computed(() => state.n + count.value)
function mutate() { state.n++ }
function add() { local.value++ }`
  const { output, result } = await createTempProject({
    'pages/index.vue': `${template.replace('</view>', '<Injected /></view>')}<script setup>
import Injected from '../components/Injected.vue'
${script}</script>`,
    'components/Injected.vue': `${template}<script setup>${script}</script>`
  })
  expect(result.errors).toEqual([])
  for (const [path, kind, mount] of [
    ['pages/index', 'Page', 'onLoad'],
    ['components/Injected', 'Component', 'attached']
  ] as const) {
    const entry = await loadWeChatRegistration(output, path, kind)
    const first = createWeChatInstance(entry.options)
    const second = createWeChatInstance(entry.options)
    const setData = first.setData
    runWeChatLifecycle(first, mount)
    runWeChatLifecycle(second, mount)
    await flushWeChatWatchers()
    expect(first.viewData).toMatchObject({ state: { n: 3 }, derived: 7, count: 4 })
    setData.mockClear()
    dispatchWeChatEvent(first, entry.wxml, '#mutate', 'tap')
    await flushWeChatWatchers()
    expect(first.viewData).toMatchObject({ state: { n: 4 }, derived: 8, count: 4 })
    expect(setData).toHaveBeenCalledTimes(1)
    setData.mockClear()
    dispatchWeChatEvent(first, entry.wxml, '#add', 'tap')
    await flushWeChatWatchers()
    expect(first.viewData).toMatchObject({ state: { n: 4 }, derived: 10, count: 6 })
    expect(second.viewData).toMatchObject({ state: { n: 3 }, derived: 7, count: 4 })
    expect(setData).toHaveBeenCalledTimes(1)
  }
})

it('locates unsupported injection factory APIs at build time and can still attach', async () => {
  const { output, result } = await createTempProject({
    'pages/index.vue': `<template><Injected /></template>
<script setup>import Injected from '../components/Injected.vue'</script>`,
    'components/Injected.vue': `<template><view>{{ fallback }} {{ ready }}</view></template>
<script setup>
import { inject as read, provide as register } from 'vue'
const fallback = read('missing', () => {
  register('nested', 'value')
  return 'attached'
}, true)
const ready = 'attached'
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toContainEqual(expect.objectContaining({
    file: expect.stringMatching(/components\/Injected\.vue$/), line: 5,
    message: expect.stringContaining('注入默认值工厂')
  }))
  const entry = await loadWeChatRegistration(output, 'components/Injected', 'Component')
  const instance = createWeChatInstance(entry.options)
  runWeChatLifecycle(instance, 'attached')
  expect(instance.data.fallback).toBeUndefined()
  expect(instance.data.ready).toBe('attached')
})

it('dispatches the payload to the Vue listener and combines an update listener with its model', async () => {
  const { result, output } = await createTempProject({
    'components/Emitter.vue': `<template><button id="emit" @tap="fire">Emit</button></template>
<script setup>
const emit = defineEmits(['pick', 'update:modelValue'])
const model = defineProps({ modelValue: String })
function fire() { emit('pick', 'payload'); emit('update:modelValue', model.modelValue + '!') }
</script>`,
    'pages/index.vue': `<template><Emitter id="emit" v-model="model" @pick="receive" @update:modelValue="record" /></template>
<script setup>
import { ref } from 'vue'
import Emitter from '../components/Emitter.vue'
const model = ref('initial')
const received = ref('')
const updated = ref('')
function receive(event) { received.value = event }
function record(payload) { updated.value = model.value + ':' + payload }
</script>`
  })
  expect(result.errors).toEqual([])
  const source = await loadWeChatRegistration(output, 'components/Emitter', 'Component')
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const emitter = createWeChatInstance(source.options, { modelValue: 'initial' })
  const instance = createWeChatInstance(page.options)
  runWeChatLifecycle(instance, 'onLoad')
  dispatchWeChatEvent(emitter, source.wxml, 'button', 'tap')
  expect(page.wxml.match(/\bbind:update:modelValue=/g)).toHaveLength(1)
  for (const [name, payload] of emitter.triggerEvent.mock.calls) {
    dispatchWeChatEvent(instance, page.wxml, 'emitter', name, payload)
  }
  expect(instance.data).toMatchObject({ model: 'initial!', received: 'payload', updated: 'initial!:initial!' })
})

it('maps static HTML models and copies template images while diagnosing platform boundaries', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" />'
  const { result, output } = await createTempProject({
    'pixel.svg': svg,
    'pages/index.vue': `<template>
<view>
  <input type="checkbox" id="agree" v-model="agree" />
  <input type="radio" id="yes" value="y" v-model="answer" />
  <select id="fruit" v-model="fruit"><option value="a">Apple</option><option value="b">Banana</option></select>
  <Teleport to="#other"><text>Stays here</text></Teleport>
  <img src="/pixel.svg" />
</view>
</template>
<script setup>
import { ref } from 'vue'
import { useRouter as useNavigation } from 'vue-router'
const router = useNavigation()
const agree = ref(false)
const answer = ref('')
const fruit = ref('a')
function push() { router.push('/pages/index') }
function replace() { router.replace('/pages/index') }
function back() { router.back() }
function store() { localStorage.setItem('key', 'value') }
function load() { return fetch('/pixel.svg') }
</script>`
  })
  expect(result.errors).toEqual([])
  for (const [line, name] of [[6, 'Teleport'], [13, 'useRouter'], [20, 'localStorage'], [21, 'fetch']]) {
    expect(result.warnings).toContainEqual(expect.objectContaining({ line, message: expect.stringContaining(String(name)) }))
  }
  const { options, js, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(js).toContain('wx.navigateTo(')
  expect(js).toContain('wx.redirectTo(')
  expect(js).toContain('wx.navigateBack(')
  expect(js).not.toContain('router.push')
  expect(wxml).toContain('<switch')
  expect(wxml).toContain('<radio-group')
  expect(wxml).toContain('<picker range="{{[\'Apple\', \'Banana\']}}"')
  expect(wxml).toContain('Stays here')
  expect(wxml).not.toContain('<teleport')
  expect(wxml).toContain('src="/pixel.svg"')
  expect(await readFile(join(output, 'pixel.svg'), 'utf8')).toBe(svg)
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  dispatchWeChatEvent(instance, wxml, '#agree', 'change', { value: true })
  dispatchWeChatEvent(instance, wxml, 'radio-group', 'change', { value: 'y' })
  expect(instance.data).toMatchObject({ agree: true, answer: 'y' })
  const pickerHandler = wxml.match(/<picker\b[^>]*\bbind:change="(\w+)"/)?.[1]
  expect(pickerHandler).toBeTruthy()
  instance[pickerHandler!]({ detail: { value: '1' }, currentTarget: { dataset: { fmpUiModelValue: ['a', 'b'] } } })
  expect(instance.data.fruit).toBe('b')
})

it('maps expression-bodied and awaited router calls with query strings and locates template diagnostics', async () => {
  const { result, output } = await createTempProject({
    'pages/index.vue': `<template>
  <view>
    <button @tap="go">Go</button>
    <button @tap="router.back()">Back</button>
  </view>
</template>
<script setup>
import { ref, onLoad } from 'vue'
import { useRouter } from 'vue-router'
const router = useRouter()
const received = ref({})
onLoad(options => { received.value = options })
const go = () => navigate('/pages/index?from=start&repeat=x&repeat=y', { q: 'one & two 百%20+', tags: ['a', 'b'], bare: null, omit: undefined })
const navigate = (path, query) => router.push({ path, query })
const visitString = () => router.push('/pages/native?id=1&name=%E4%B8%AD')
const visitTemplate = id => router.push(\`/pages/native?id=\${id}\`)
const visitScalar = () => router.push({ path: '/pages/native', query: { id: 1, name: '中 文', flag: false } })
async function replace() {
  await router.replace('/pages/index')
  return 'done'
}
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toContainEqual(expect.objectContaining({ line: 4, message: expect.stringContaining('不支持此内联表达式') }))
  const navigateTo = vi.fn()
  const redirectTo = vi.fn()
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page', undefined, { wx: { navigateTo, redirectTo } })
  const instance = createWeChatInstance(options)
  dispatchWeChatEvent(instance, wxml, 'button', 'tap')
  const url = navigateTo.mock.calls[0]?.[0]?.url
  expect(url).toMatch(/^\/pages\/index\?from=start&q=one%20%26%20two%20%E7%99%BE%2520%2B&__fmpRouteQuery=/)
  const envelope = url.split('__fmpRouteQuery=')[1]
  for (const value of [envelope, decodeURIComponent(envelope)]) {
    runWeChatLifecycle(instance, 'onLoad', { __fmpRouteQuery: value, scene: 'share%20link' })
    expect(instance.data.received).toEqual({
      from: 'start', repeat: ['x', 'y'], q: 'one & two 百%20+', tags: ['a', 'b'], bare: null, scene: 'share link'
    })
    expect(instance.options).toEqual(instance.data.received)
  }
  const nativeOptions = { id: '9', from: 'share' }
  runWeChatLifecycle(instance, 'onLoad', nativeOptions)
  expect(instance.data.received).toEqual(nativeOptions)
  expect(instance.options).toBe(nativeOptions)
  instance.visitString()
  instance.visitTemplate(7)
  instance.visitScalar()
  expect(navigateTo.mock.calls.slice(1).map(([options]) => options.url)).toEqual([
    '/pages/native?id=1&name=%E4%B8%AD',
    '/pages/native?id=7',
    '/pages/native?id=1&name=%E4%B8%AD%20%E6%96%87&flag=false'
  ])
  const scalarUrl = navigateTo.mock.calls[3]?.[0]?.url
  const scalarOptions = Object.fromEntries(scalarUrl.split('?')[1].split('&').map((part: string) => part.split('=')))
  runWeChatLifecycle(instance, 'onLoad', { ...scalarOptions, literal: '%2520', malformed: '%E0%A4%A', plus: '%2B' })
  expect(instance.data.received).toEqual({ id: '1', name: '中 文', flag: 'false', literal: '%20', malformed: '%E0%A4%A', plus: '+' })
  expect(instance.options).toEqual(instance.data.received)
  let finished = false
  const pending = instance.replace().then(() => { finished = true })
  await Promise.resolve()
  expect(finished).toBe(false)
  expect(redirectTo.mock.calls[0]?.[0]?.url).toBe('/pages/index')
  redirectTo.mock.calls[0]?.[0]?.success()
  await pending
  expect(finished).toBe(true)
})

it('reports absolute SFC source lines for unsupported router calls and multiple emit payloads', async () => {
  const { result } = await createTempProject({
    'pages/index.vue': `<template>
  <view />
</template>

<script setup>
import { useRouter } from 'vue-router'
const router = useRouter()
function go() {
  router.push({ name: 'home' })
}
</script>`,
    'components/Emitter.vue': `<template>
  <button @tap="fire">Emit</button>
</template>

<script setup>
const emit = defineEmits(['multi'])
function fire() {
  emit('multi', 1, 2)
}
</script>`
  })
  expect(result.errors.map(error => error.message).join('\n')).toMatch(/pages\/index\.vue:9: useRouter/)
  expect(result.warnings).toContainEqual(expect.objectContaining({
    file: expect.stringContaining('components/Emitter.vue'),
    line: 8, message: expect.stringContaining('只接收一个 payload')
  }))
})

it('静态展开 composable 的具名函数、局部调用与作用域遮蔽', async () => {
  const path = 'pages/composable-functions/index'
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ first }} {{ second }}</view></template>
<script setup>
import { ref } from 'vue'
function useCounter(seed) {
  function increment(count) { add(count + seed) }
  const count = ref(seed)
  function add(step) { count.value += step }
  return { count, increment }
}
const { count: first, increment: incrementFirst } = useCounter(2)
const { count: second, increment: incrementSecond } = useCounter(5)
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const { options, js } = await loadWeChatRegistration(output, path, 'Page')
  expect(js).not.toContain('useCounter')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  instance.incrementFirst(1)
  instance.incrementSecond(2)
  await flushWeChatWatchers()
  expect(instance.data).toMatchObject({ first: 5, second: 12 })
  expect(instance.viewData).toEqual(instance.data)
})

it('为注入值不能直接作为 watch 源报告原因、文件和行号', async () => {
  const path = 'pages/injected-watch/index'
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ injected }}</view></template>
<script setup>
import { inject, watch as observe } from 'vue'
const injected = inject('theme', 'light')
observe(injected, () => console.log('unsupported injected watch'))
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([expect.objectContaining({
    file: expect.stringMatching(/pages\/injected-watch\/index\.vue$/),
    line: 5,
    message: expect.stringContaining('原生 inject 读取的是透传值，不是可订阅的 ref 或 reactive 对象')
  })])
  const { js } = await loadWeChatRegistration(output, path, 'Page')
  expect(js).not.toContain('unsupported injected watch')
})

it('deep watcher 观察同一 flush 内的加键再删键，不影响浅监听或其他对象', async () => {
  const path = 'pages/transient-shape/index'
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ calls }} {{ unrelated }} {{ shallow }}</view></template>
<script setup>
import { reactive, ref, watch } from 'vue'
const state = reactive({ nested: { stable: 1 }, other: { stable: 2 } })
const calls = ref([])
const unrelated = ref(0)
const shallow = ref(0)
watch(() => state.nested, (next, prev) => {
  calls.value.push([Object.keys(next).join(), Object.keys(prev).join()])
}, { deep: true })
watch(() => state.other, () => { unrelated.value++ }, { deep: true })
watch(() => state.nested, () => { shallow.value++ })
function edit() { state.nested.temp = true; delete state.nested.temp }
function sameValue() { state.nested.stable = 1 }
</script>`
  })
  expect(result.errors).toEqual([])
  const { options } = await loadWeChatRegistration(output, path, 'Page')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  instance.edit()
  expect(instance.data.calls).toEqual([])
  await flushWeChatWatchers()
  expect(instance.data).toMatchObject({ calls: [['stable', 'stable']], unrelated: 0, shallow: 0 })
  instance.sameValue()
  await flushWeChatWatchers()
  expect(instance.data.calls).toHaveLength(1)
  expect(instance.viewData).toEqual(instance.data)
})

it.each(['Page', 'Component'] as const)('%s 卸载后释放 pending 和所有 inFlight 的 nextTick', async register => {
  const path = register === 'Page' ? 'pages/dispose/index' : 'components/Dispose'
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ n }}</view></template>
<script setup>
import { ref } from 'vue'
const n = ref(0)
</script>`
  })
  expect(result.errors).toEqual([])
  const { options } = await loadWeChatRegistration(output, path, register)
  const instance = createWeChatInstance(options)
  const nativeSetData = instance.setData
  const callbacks: Array<() => void> = []
  nativeSetData.mockImplementation((_, callback) => { if (callback) callbacks.push(callback) })
  runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
  await Promise.resolve()
  const first = vi.fn()
  const second = vi.fn()
  const pending = vi.fn()
  const nativeAck = vi.fn()
  void instance._nextTick(first)
  instance.setData({ n: 1 }, nativeAck)
  await Promise.resolve()
  void instance._nextTick(second)
  instance.setData({ n: 2 })
  void instance._nextTick(pending)
  expect(callbacks).toHaveLength(2)
  expect(first).not.toHaveBeenCalled()
  expect(second).not.toHaveBeenCalled()
  expect(pending).not.toHaveBeenCalled()
  runWeChatLifecycle(instance, register === 'Page' ? 'onUnload' : 'detached')
  await flushWeChatWatchers()
  expect(first).toHaveBeenCalledOnce()
  expect(second).toHaveBeenCalledOnce()
  expect(pending).toHaveBeenCalledOnce()
  expect(nativeSetData).toHaveBeenCalledTimes(2)
  for (const acknowledge of callbacks) acknowledge()
  const after = vi.fn()
  await instance._nextTick(after)
  expect(after).toHaveBeenCalledOnce()
  expect(nativeAck).not.toHaveBeenCalled()
})

it('pre watcher 抛异常仍发布同批的普通值、派生值和 watcher 写入', async () => {
  const path = 'pages/batch-error/index'
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ boom }}{{ n }}{{ dbl }}{{ ran }}</view></template>
<script setup>
import { computed, ref, watch } from 'vue'
const boom = ref(0)
const n = ref(0)
const ran = ref(0)
const dbl = computed(() => n.value * 2)
watch(boom, () => { ran.value++; throw new Error('boom') })
function explode() { boom.value++; n.value = 55 }
</script>`
  })
  expect(result.errors).toEqual([])
  const { options } = await loadWeChatRegistration(output, path, 'Page')
  const instance = createWeChatInstance(options)
  const setData = instance.setData
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  setData.mockClear()
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    instance.explode()
    expect(instance.data).toMatchObject({ boom: 1, n: 55, dbl: 110, ran: 0 })
    expect(instance.viewData).toMatchObject({ boom: 0, n: 0, dbl: 0, ran: 0 })
    const tick = instance._nextTick()
    await flushWeChatWatchers()
    await tick
    expect(report).toHaveBeenCalledOnce()
    expect(report).toHaveBeenCalledWith(expect.stringContaining('pre watcher'), expect.objectContaining({ message: 'boom' }))
    expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ boom: 1, n: 55, dbl: 110, ran: 1 }])
    expect(instance.viewData).toEqual(instance.data)
  } finally {
    report.mockRestore()
  }
})

it('合批保留数字对象键和数组下标的原生路径写法', async () => {
  const path = 'pages/keyed-paths/index'
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ cnt }}</view></template>
<script setup>
import { computed, reactive, ref } from 'vue'
const state = reactive({ byId: { 7: { name: 'a' }, x: { name: 'x' } }, rows: [{ 5: 'before', extra: true }] })
const sel = ref({ k: true })
const cnt = computed(() => Object.keys(state.byId).length)
function edit() {
  state.byId[7].name = 'b'
  state.byId[42] = { name: 'new' }
  sel.value[3] = true
  state.rows[0][5] = 'after'
}
</script>`
  })
  expect(result.errors).toEqual([])
  const { options } = await loadWeChatRegistration(output, path, 'Page')
  const instance = createWeChatInstance(options)
  const setData = instance.setData
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  setData.mockClear()
  instance.edit()
  await flushWeChatWatchers()
  expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{
    'state.byId.7.name': 'b', 'state.byId.42': { name: 'new' }, 'sel.3': true,
    'state.rows[0].5': 'after', cnt: 3
  }])
  expect(instance.viewData).toEqual(instance.data)
  expect(instance.viewData).toMatchObject({
    state: { byId: { 7: { name: 'b' }, x: { name: 'x' }, 42: { name: 'new' } }, rows: [{ 5: 'after', extra: true }] },
    sel: { 3: true, k: true }, cnt: 3
  })
  instance.setData({ 'newObject.9.name': 'object', 'newArray[0].name': 'array', 'newObject.length': 4 })
  await flushWeChatWatchers()
  expect(instance.data.newObject).toEqual({ 9: { name: 'object' }, length: 4 })
  expect(instance.data.newArray).toEqual([{ name: 'array' }])
  expect(instance.viewData).toEqual(instance.data)
})

it.each(['ref', 'reactive'] as const)('%s 发布删除后的父对象，并对结构性数组操作只发布一次', async kind => {
  const path = 'pages/collections/index'
  const source = kind === 'ref' ? 'state.value' : 'state'
  const { result, output } = await createTempProject({
    'app.vue': '<template><view /></template>',
    [path + '.vue']: `<template><view>{{ items }}{{ summary }}</view></template>
<script setup>
import { computed, reactive, ref, watch } from 'vue'
const state = ${kind}({ list: [3, 1, 2], form: { keep: 1, deep: { b: 2 } }, rows: [{ id: 1 }, { id: 2 }] })
const summary = computed(() => ${source}.list.join(',') + ':' + (${source}.form.deep?.b ?? '-'))
const items = computed(() => ${source}.rows)
const hits = ref(0)
watch(summary, () => { hits.value++ }, { flush: 'sync' })
function push() { ${source}.list.push(4, 5) }
function pop() { ${source}.list.pop() }
function splice() { ${source}.list.splice(1, 2, 8) }
function sort() { ${source}.list.sort((a, b) => a - b) }
function reverse() { ${source}.list.reverse() }
function shift() { ${source}.list.shift() }
function unshift() { ${source}.list.unshift(1, 2) }
function fill() { ${source}.list.fill(7, 1, 3) }
function copyWithin() { ${source}.list.copyWithin(2, 0, 2) }
function truncate() { ${source}.list.length = 0 }
function writeIndex() { ${source}.list[0] = 100 }
function remove() { delete ${source}.form.deep }
function moveAndEdit() {
  const first = ${source}.rows[0]
  ${source}.rows.reverse()
  first.id = 3
}
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const { options } = await loadWeChatRegistration(output, path, 'Page')
  const instance = createWeChatInstance(options)
  const setData = instance.setData
  const applyPatch = setData.getMockImplementation()!
  setData.mockImplementation((patch, callback) => applyPatch(JSON.parse(JSON.stringify(patch)), callback))
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  const operations = [
    ['push', [3, 1, 2, 4, 5]], ['pop', [3, 1, 2, 4]], ['splice', [3, 8, 4]],
    ['sort', [3, 4, 8]], ['reverse', [8, 4, 3]], ['shift', [4, 3]],
    ['unshift', [1, 2, 4, 3]], ['fill', [1, 7, 7, 3]], ['copyWithin', [1, 7, 1, 7]],
    ['truncate', []]
  ] as const
  const sourcePatches = () => setData.mock.calls.map(([patch]) => patch)
    .map(patch => Object.fromEntries(Object.entries(patch).filter(([key]) => key.startsWith('state.'))))
    .filter(patch => Object.keys(patch).length > 0)
  for (const [method, list] of operations) {
    setData.mockClear()
    instance[method]()
    expect(instance.data.summary).toBe(list.join(',') + ':2')
    expect(setData, method).not.toHaveBeenCalled()
    await flushWeChatWatchers()
    expect(sourcePatches(), method).toEqual([{ 'state.list': list }])
    expect(instance.viewData, method).toEqual(instance.data)
  }
  setData.mockClear()
  instance.remove()
  await flushWeChatWatchers()
  expect(sourcePatches()).toEqual([{ 'state.form': { keep: 1 } }])
  expect(instance.data.state.form).not.toHaveProperty('deep')
  expect(instance.data.summary).toBe(':-')
  expect(instance.data.hits).toBe(operations.length + 1)
  instance.push()
  await flushWeChatWatchers()
  setData.mockClear()
  instance.writeIndex()
  await flushWeChatWatchers()
  expect(sourcePatches()).toEqual([{ 'state.list[0]': 100 }])
  expect(instance.data.state.list).toEqual([100, 5])
  expect(instance.data.summary).toBe('100,5:-')
  expect(instance.viewData).toEqual(instance.data)
  setData.mockClear()
  instance.moveAndEdit()
  await flushWeChatWatchers()
  expect(sourcePatches()).toEqual([{ 'state.rows': [{ id: 2 }, { id: 3 }] }])
  expect(instance.data.items).toEqual([{ id: 2 }, { id: 3 }])
})

it('微信 setData 模拟器区分点号属性、括号下标和 length 属性', () => {
  const instance = createWeChatInstance({ data: { list: [3, 1, 2] } })
  instance.setData({ 'list.0': 100 })
  expect(instance.data.list).toEqual({ 0: 100 })
  instance.setData({ list: [3, 1, 2], 'list[0]': 100 })
  expect(instance.data.list).toEqual([100, 1, 2])
  instance.setData({ 'list.length': 1 })
  expect(instance.data.list).toEqual({ length: 1 })
})

it.each([
  ['Page', 'pages/Batch/index', 'onLoad'],
  ['Component', 'components/Batch', 'attached']
] as const)('%s 分实例合并写入，按 sync、pre、原生回调、post、nextTick 顺序运行', async (register, path, lifecycle) => {
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ left }} {{ derived }}</view></template>
<script setup>
import { nextTick, ref, shallowRef, watch } from 'vue'
const list = ref([])
const left = ref(0)
const right = ref(0)
const derived = ref(0)
const form = ref({ keep: 1, drop: 2 })
const trace = shallowRef([])
function getTrace() { return trace.value }
watch([left, right], ([a, b]) => trace.value.push('sync:' + a + ':' + b), { flush: 'sync' })
watch([left, right], ([a, b]) => {
  trace.value.push('pre:' + a + ':' + b)
  derived.value = a + b
})
watch([left, right], ([a, b]) => trace.value.push('post:' + a + ':' + b + ':' + derived.value), { flush: 'post' })
function write() {
  for (let i = 0; i < 5; i++) list.value.push(i)
  list.value[0] = 10
  left.value = 1
  right.value = 2
  form.value.drop = undefined
  const finished = () => trace.value.push('tick')
  return (function() { return nextTick(finished) })()
}
function index() { list.value[1] = 20; return nextTick() }
function wait() { return nextTick(() => trace.value.push('idle')) }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const { options } = await loadWeChatRegistration(output, path, register)
  const make = () => {
    const instance = createWeChatInstance(options, {}, () => instance.getTrace().push('render'))
    const setData = instance.setData
    runWeChatLifecycle(instance, lifecycle)
    return { instance, setData }
  }
  const first = make()
  const second = make()
  await flushWeChatWatchers()
  for (const { instance, setData } of [first, second]) {
    instance.getTrace().length = 0
    setData.mockClear()
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const ticks = [first.instance.write(), second.instance.write()]
    for (const { instance, setData } of [first, second]) {
      expect(instance.getTrace()).toEqual(['sync:1:0', 'sync:1:2'])
      expect(setData).not.toHaveBeenCalled()
    }
    await Promise.all(ticks)
    for (const { instance, setData } of [first, second]) {
      expect(instance.getTrace()).toEqual(['sync:1:0', 'sync:1:2', 'pre:1:2', 'render', 'post:1:2:3', 'tick'])
      expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{
        list: [10, 1, 2, 3, 4], left: 1, right: 2, form: { keep: 1 }, derived: 3
      }])
    }
    first.setData.mockClear()
    await first.instance.index()
    expect(first.setData.mock.calls.map(([patch]) => patch)).toEqual([{ 'list[1]': 20 }])
    expect(first.instance.data.list).toEqual([10, 20, 2, 3, 4])
    const idle = first.instance.wait()
    expect(first.instance.getTrace().at(-1)).toBe('render')
    await idle
    expect(first.instance.getTrace().at(-1)).toBe('idle')
    expect(first.setData).toHaveBeenCalledTimes(1)
    expect(second.setData).toHaveBeenCalledTimes(1)
    first.setData.mockClear()
    first.instance.setData({ 'list.0': 42, 'list.length': 1, 'form.keep': undefined, empty: undefined })
    await flushWeChatWatchers()
    expect(first.setData.mock.calls.map(([patch]) => patch)).toEqual([{ list: [42], form: {}, empty: null }])
    expect(warn).not.toHaveBeenCalled()
  } finally {
    warn.mockRestore()
  }
})

it('deep watcher 保留循环、undefined、函数引用及 Date 的旧快照', async () => {
  const path = 'pages/Deep/index'
  const { result, output } = await createTempProject({
    [path + '.vue']: `<template><view>{{ hits }}</view></template>
<script setup>
import { ref, shallowRef, watch, computed } from 'vue'
function make() {
  const data = { date: new Date(0), callback: () => 1 }
  data.self = data
  return data
}
const state = ref(make())
const hits = ref(0)
const pulse = ref(0)
const unsafe = computed(() => [new Date(pulse.value * 0)])
watch(state, (next, old) => {
  if (next.self !== next || (old && old.self !== old)) throw new Error('循环快照不完整')
  const describe = value => [
    Object.prototype.hasOwnProperty.call(value, 'field'),
    typeof value.date === 'string' ? value.date : value.date.getTime(),
    value.callback()
  ].join(':')
  hits.value++
  history.value.push(describe(old) + '->' + describe(next))
}, { deep: true })
const history = shallowRef([])
function getHistory() { return history.value }
function addUndefined() { state.value.field = undefined }
function deleteUndefined() { delete state.value.field }
function replaceFunction() { state.value.callback = () => 2 }
function setDate() { state.value.date.setTime(1); pulse.value++ }
function sameDate() { state.value.date = new Date(1) }
function stringDate() { state.value.date = new Date(1).toJSON() }
</script>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([])
  const { options } = await loadWeChatRegistration(output, path, 'Page')
  const instance = createWeChatInstance(options)
  const setData = instance.setData
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    for (const method of ['addUndefined', 'deleteUndefined', 'replaceFunction', 'setDate', 'sameDate', 'stringDate']) {
      setData.mockClear()
      instance[method]()
      await flushWeChatWatchers()
      expect(setData, method).toHaveBeenCalledTimes(1)
      if (method === 'setDate') expect(setData.mock.calls[0]![0]).toHaveProperty('unsafe', [new Date(0)])
      if (method === 'sameDate') expect(instance.data.hits).toBe(4)
    }
    expect(instance.getHistory()).toEqual([
      'false:0:1->true:0:1',
      'true:0:1->false:0:1',
      'false:0:1->false:0:2',
      'false:0:2->false:1:2',
      'false:1:2->false:1970-01-01T00:00:00.001Z:2'
    ])
    expect(instance.data.hits).toBe(5)
    expect(warn).not.toHaveBeenCalled()
  } finally {
    warn.mockRestore()
  }
})

async function createTempProject(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fuckmp-composition-api-'))
  dirs.push(root)
  const src = join(root, 'src')
  const output = join(root, 'dist')

  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(src, relPath)
    await mkdir(dirname(absPath), { recursive: true })
    await writeFile(absPath, content, 'utf8')
  }

  const compiler = new Vue3MiniprogramCompiler({
    input: src,
    output,
    appId: 'wx1234567890abcdef'
  })
  const result = await compiler.compile()
  return { root, src, output, result }
}

function readInjectionPacket(wxml: string, data: Record<string, unknown>): Record<string, unknown> {
  const module = { exports: {} }
  const wxs = wxml.match(/<wxs module="fmpInjection">([^]*?)<\/wxs>/)?.[1]
  if (wxs) runInNewContext(wxs, { module })
  const binding = wxml.match(/fmp-inject="{{(.*?)}}"/)?.[1]
  if (!binding) throw new Error('Missing native injection binding')
  return runInNewContext(binding, { ...data, fmpInjection: module.exports })
}

function expectWxsSyntax(source: string) {
  const unsupported = new Set([
    'ForInStatement', 'ForOfStatement', 'ArrowFunctionExpression', 'SpreadElement', 'RestElement',
    'TemplateLiteral', 'ObjectMethod', 'ClassDeclaration', 'ClassExpression', 'OptionalMemberExpression',
    'OptionalCallExpression', 'ObjectPattern', 'ArrayPattern'
  ])
  function check(node: Node) {
    expect(unsupported.has(node.type), node.type).toBe(false)
    if (node.type === 'VariableDeclaration') expect(node.kind).toBe('var')
    for (const key of VISITOR_KEYS[node.type] ?? []) {
      const child: Node | Node[] | null | undefined = Reflect.get(node, key)
      if (Array.isArray(child)) child.forEach(entry => { if (entry) check(entry) })
      else if (child) check(child)
    }
  }
  check(parse(source))
}

describe('Vue 3.5 Composition API 原生映射与运行期契约', () => {
  it('按数值 deep 限定原生 Page 的 watcher 深度', async () => {
    const { result, output } = await createTempProject({
      'pages/depth.vue': `<template><view>
<button id="leaf" @tap="leaf" />
<button id="child" @tap="child" />
<button id="root" @tap="root">{{ one }}|{{ two }}|{{ all }}|{{ zero }}|{{ shallow }}|{{ multi }}</button>
</view></template>
<script setup>
import { reactive, ref, watch } from 'vue'
const src = ref({ child: { n: 0 } })
const state = reactive({ child: { n: 0 } })
const one = ref(0)
const two = ref(0)
const all = ref(0)
const zero = ref(0)
const shallow = ref(0)
const multi = ref(0)
watch(src, () => { one.value++ }, { deep: 1 })
watch(src, () => { two.value++ }, { deep: 2 })
watch(src, () => { all.value++ }, { deep: true })
watch(() => src.value, () => { zero.value++ }, { deep: 0 })
watch(state, () => { shallow.value++ }, { deep: false })
watch([src, state], () => { multi.value++ }, { deep: 2 })
function leaf() { src.value.child.n++; state.child.n++ }
function child() { src.value.child = { n: 1 }; state.child = { n: 1 } }
function root() { src.value = { child: { n: 1 } } }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options, wxml } = await loadWeChatRegistration(output, 'pages/depth', 'Page')
    const first = createWeChatInstance(options)
    const second = createWeChatInstance(options)
    runWeChatLifecycle(first, 'onLoad')
    runWeChatLifecycle(second, 'onLoad')

    dispatchWeChatEvent(first, wxml, '#leaf', 'tap')
    await flushWeChatWatchers()
    expect(first.viewData).toMatchObject({ one: 0, two: 1, all: 1, zero: 0, shallow: 0, multi: 0 })
    dispatchWeChatEvent(first, wxml, '#child', 'tap')
    await flushWeChatWatchers()
    expect(first.viewData).toMatchObject({ one: 1, two: 2, all: 2, zero: 0, shallow: 1, multi: 1 })
    dispatchWeChatEvent(first, wxml, '#root', 'tap')
    await flushWeChatWatchers()
    expect(first.viewData).toMatchObject({ one: 2, two: 3, all: 3, zero: 1, shallow: 1, multi: 2 })
    expect(second.viewData).toMatchObject({ one: 0, two: 0, all: 0, zero: 0, shallow: 0, multi: 0 })
  })

  it('原生 Component 不追踪或发布 markRaw 内部变更', async () => {
    const { result, output } = await createTempProject({
      'pages/index.vue': '<template><RawState fmp-mode="native" /></template><script setup>import RawState from "../components/RawState.vue"</script>',
      'components/RawState.vue': `<template><view>
<button id="raw" @tap="mutateRaw">{{ state.inner.n }}|{{ leafHits }}|{{ deepHits }}|{{ rawHits }}</button>
<button id="other" @tap="mutateOther">{{ other }}</button>
<button id="replace" @tap="replace" />
</view></template>
<script setup>
import { markRaw, reactive, ref, watch } from 'vue'
const raw = markRaw({ n: 0 })
const state = reactive({ inner: raw })
const other = ref(0)
const leafHits = ref(0)
const deepHits = ref(0)
const rawHits = ref(0)
watch(() => state.inner.n, () => { leafHits.value++ })
watch(state, () => { deepHits.value++ })
watch(() => raw.n, () => { rawHits.value++ })
function mutateRaw() { state.inner.n++ }
function mutateOther() { other.value++ }
function replace() { state.inner = markRaw({ n: 2 }) }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options, wxml } = await loadWeChatRegistration(output, 'components/RawState', 'Component')
    const first = createWeChatInstance(options)
    const second = createWeChatInstance(options)
    const setData = first.setData
    runWeChatLifecycle(first, 'attached')
    runWeChatLifecycle(second, 'attached')
    await flushWeChatWatchers()
    setData.mockClear()

    dispatchWeChatEvent(first, wxml, '#raw', 'tap')
    await flushWeChatWatchers()
    expect(first.state.inner.n).toBe(1)
    expect(setData).not.toHaveBeenCalled()
    expect(first.viewData).toMatchObject({ state: { inner: { n: 0 } }, leafHits: 0, deepHits: 0, rawHits: 0 })
    dispatchWeChatEvent(first, wxml, '#other', 'tap')
    await flushWeChatWatchers()
    expect(setData).toHaveBeenCalledTimes(1)
    expect(first.viewData).toMatchObject({ state: { inner: { n: 1 } }, other: 1, leafHits: 0, deepHits: 0, rawHits: 0 })
    dispatchWeChatEvent(first, wxml, '#replace', 'tap')
    await flushWeChatWatchers()
    expect(first.viewData).toMatchObject({ state: { inner: { n: 2 } }, leafHits: 1, deepHits: 1, rawHits: 0 })
    expect(second.state.inner.n).toBe(0)
    expect(second.viewData).toMatchObject({ state: { inner: { n: 0 } }, other: 0, leafHits: 0, deepHits: 0 })
  })

  it('publishes current markRaw values for all bindings and aliases in one native patch', async () => {
    const { result, output } = await createTempProject({
      'pages/index.vue': `<template><view>
<button id="raw" @tap="mutateRaw">{{ state.raw.n }}|{{ big.n }}|{{ holder[0].n }}</button>
<button id="state" @tap="publishState">{{ state.list.length }}|{{ boxed.raw.n }}</button>
<button id="holder" @tap="publishHolder">{{ holder.length }}</button>
<button id="unrelated" @tap="mutateAndPublish">{{ k }}|{{ alias.raw.n }}|{{ derived.n }}</button>
<button id="alias" @tap="publishAlias">{{ state.alias.n }}</button>
</view></template>
<script setup>
import { computed, markRaw, reactive, ref } from 'vue'
const big = markRaw({ n: 0 })
const state = reactive({ raw: markRaw({ n: 0 }), alias: big, list: [] })
const boxed = ref({ raw: markRaw({ n: 0 }), list: [] })
let holder = [big]
const alias = { raw: big }
const derived = computed(() => state.alias)
const k = ref(0)
function mutateRaw() { state.raw.n++; boxed.value.raw.n++; big.n++ }
function publishState() { state.list.push(1); boxed.value.list.push(1) }
function publishHolder() { holder.push({ n: 2 }) }
function mutateAndPublish() { state.raw.n++; k.value++ }
function publishAlias() { big.n++; k.value++ }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
    const first = createWeChatInstance(page.options)
    const second = createWeChatInstance(page.options)
    const setData = first.setData
    runWeChatLifecycle(first, 'onLoad')
    runWeChatLifecycle(second, 'onLoad')
    await flushWeChatWatchers()
    setData.mockClear()

    dispatchWeChatEvent(first, page.wxml, '#raw', 'tap')
    await flushWeChatWatchers()
    expect(setData).not.toHaveBeenCalled()
    expect(first.viewData).toMatchObject({
      state: { raw: { n: 0 }, alias: { n: 0 } }, boxed: { raw: { n: 0 } },
      big: { n: 0 }, holder: [{ n: 0 }], alias: { raw: { n: 0 } }, derived: { n: 0 }
    })
    dispatchWeChatEvent(first, page.wxml, '#state', 'tap')
    await flushWeChatWatchers()
    expect(setData).toHaveBeenCalledTimes(1)
    expect(first.viewData).toMatchObject({
      state: { raw: { n: 1 }, alias: { n: 1 }, list: [1] }, boxed: { raw: { n: 1 }, list: [1] }, big: { n: 1 },
      holder: [{ n: 1 }], alias: { raw: { n: 1 } }, derived: { n: 1 }
    })
    setData.mockClear()

    dispatchWeChatEvent(first, page.wxml, '#holder', 'tap')
    await flushWeChatWatchers()
    expect(setData).toHaveBeenCalledTimes(1)
    expect(first.viewData).toMatchObject({ big: { n: 1 }, holder: [{ n: 1 }, { n: 2 }] })

    setData.mockClear()
    dispatchWeChatEvent(first, page.wxml, '#unrelated', 'tap')
    await flushWeChatWatchers()
    expect(setData).toHaveBeenCalledTimes(1)
    expect(first.viewData).toMatchObject({ k: 1, state: { raw: { n: 2 } } })

    setData.mockClear()
    dispatchWeChatEvent(first, page.wxml, '#alias', 'tap')
    await flushWeChatWatchers()
    expect(setData).toHaveBeenCalledTimes(1)
    expect(first.viewData).toMatchObject({
      k: 2, state: { alias: { n: 2 } }, big: { n: 2 }, holder: [{ n: 2 }, { n: 2 }],
      alias: { raw: { n: 2 } }, derived: { n: 2 }
    })

    expect(second.viewData).toMatchObject({
      k: 0, state: { raw: { n: 0 }, list: [] }, boxed: { raw: { n: 0 }, list: [] },
      big: { n: 0 }, holder: [{ n: 0 }], alias: { raw: { n: 0 } }, derived: { n: 0 }
    })
  })

  it('watch 支持 ref/reactive/多源/immediate/once/onWatcherCleanup/stop 并在 onUnload 自动停止', async () => {
    const { result, output } = await createTempProject({
      'pages/watch/index.vue': `
        <template>
          <button id="inc" @click="inc">inc</button>
          <button id="rename" @click="rename">rename</button>
          <button id="halt" @click="halt">halt</button>
        </template>
        <script setup lang="ts">
        import { ref, reactive, watch, onWatcherCleanup } from 'vue'

        const count = ref(1)
        const state = reactive({ label: 'a' })
        const log = ref<string[]>([])
        const onceCount = ref(0)
        const cleanups = ref(0)

        const stopCount = watch(count, (next, prev) => {
          log.value = [...log.value, String(prev) + '->' + String(next)]
          onWatcherCleanup(() => {
            cleanups.value += 1
          })
        }, { immediate: true })

        watch(count, () => {
          onceCount.value += 1
        }, { once: true })

        watch([count, () => state.label], ([nextCount, nextLabel], [oldCount, oldLabel]) => {
          log.value = [...log.value, 'multi:' + String(oldCount) + ':' + String(oldLabel) + '->' + String(nextCount) + ':' + String(nextLabel)]
        })

        function inc() { count.value += 1 }
        function rename() { state.label = 'b' }
        function halt() { stopCount() }
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/watch/index', 'Page')
    expect(js).not.toContain('watch(count')
    expect(js).toContain('_initWatchers')
    expect(js).toContain('_stopAllWatchers')
    expect(js).not.toContain('function attachNativeWatchers')
    expect(await readFile(join(output, 'runtime-injection.js'), 'utf8')).toContain('function attachNativeWatchers')

    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')

    // immediate: true 在 onLoad 时触发一次
    expect(instance.data.log).toEqual(['undefined->1'])
    expect(instance.data.onceCount).toBe(0)
    expect(instance.data.cleanups).toBe(0)

    // 第一次变更：触发 count watcher（先执行旧 cleanup）、once watcher、多源 watcher
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    await Promise.resolve()
    expect(instance.data.count).toBe(2)
    expect(instance.data.cleanups).toBe(1)
    expect(instance.data.onceCount).toBe(1)
    expect(instance.data.log).toContain('1->2')
    expect(instance.data.log).toContain('multi:1:a->2:a')

    // 第二次变更：once watcher 不再触发；cleanup 再次执行
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    await Promise.resolve()
    expect(instance.data.onceCount).toBe(1)
    expect(instance.data.cleanups).toBe(2)

    // reactive 字段变更：触发多源 watcher
    dispatchWeChatEvent(instance, wxml, '#rename', 'tap')
    await Promise.resolve()
    expect(instance.data.log).toContain('multi:3:a->3:b')

    // 调用 stop 句柄：立刻执行 cleanup 且后续 count 变更不再触发 stopCount
    dispatchWeChatEvent(instance, wxml, '#halt', 'tap')
    expect(instance.data.cleanups).toBe(3)
    const logLenAfterStop = instance.data.log.length
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    await Promise.resolve()
    expect(instance.data.log.slice(logLenAfterStop)).not.toContain('3->4')
    expect(instance.data.log.slice(logLenAfterStop)).toContain('multi:3:b->4:b')

    // onUnload 停止剩余全部 watcher
    runWeChatLifecycle(instance, 'onUnload')
    const logLenAfterUnload = instance.data.log.length
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    await Promise.resolve()
    expect(instance.data.log.length).toBe(logLenAfterUnload)
  })

  it.each(['pre', 'post', 'sync'])('computed watcher (%s) 仅发布变化的值，不误报更新上限', async (flush) => {
    const { result, output } = await createTempProject({
      'pages/computed-watch/index.vue': `<template><view>{{ dbl }}</view></template>
<script setup>
import { ref, computed, watch } from 'vue'
const n = ref(0)
const other = ref(0)
const seen = ref(0)
const log = ref([])
const dbl = computed(() => n.value * 2)
watch(dbl, v => { seen.value = v }, { flush: '${flush}' })
watch([dbl, n], ([next, count]) => { log.value = [...log.value, next + ':' + count] })
function inc() { n.value++ }
function touchOther() { other.value++ }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options } = await loadWeChatRegistration(output, 'pages/computed-watch/index', 'Page')
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    const patches = () => setData.mock.calls.map(([patch]) => patch)
    const computedWrites = () => patches().filter(patch => Object.hasOwn(patch, 'dbl')).map(({ dbl }) => ({ dbl }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      runWeChatLifecycle(instance, 'onLoad')
      await flushWeChatWatchers()
      expect(computedWrites()).toEqual([{ dbl: 0 }])
      expect(patches()).toEqual([{ n: 0, other: 0, seen: 0, log: [], dbl: 0 }])
      expect(instance.data.log).toEqual([])
      for (const count of [1, 2]) {
        setData.mockClear()
        instance.inc()
        if (flush === 'sync') expect(instance.data.seen).toBe(count * 2)
        await flushWeChatWatchers()
        expect(computedWrites()).toEqual([{ dbl: count * 2 }])
        const sourcePatch = { n: count, dbl: count * 2, log: Array.from({ length: count }, (_, i) => (2 * (i + 1)) + ':' + (i + 1)) }
        expect(patches()).toEqual(flush === 'post'
          ? [sourcePatch, { seen: count * 2 }]
          : [{ ...sourcePatch, seen: count * 2 }])
        expect(instance.data).toMatchObject({ n: count, dbl: count * 2, seen: count * 2 })
      }
      expect(instance.data.log).toEqual(['2:1', '4:2'])
      setData.mockClear()
      instance.touchOther()
      await flushWeChatWatchers()
      expect(computedWrites()).toEqual([])
      expect(patches()).toEqual([{ other: 1 }])
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('16 轮'))
      expect(error).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it('重新发布原地修改的 computed 集合，但不触发浅 watcher', async () => {
    const { result, output } = await createTempProject({
      'pages/collection/index.vue': `<template><view>{{ items }} {{ user }}</view></template>
<script setup>
import { reactive, ref, computed, watch } from 'vue'
const state = reactive({ list: [1], user: { name: 'a' } })
const changes = ref(0)
const items = computed(() => state.list)
const user = computed(() => state.user)
watch([items, user], () => { changes.value++ })
function push() { state.list.push(2) }
function rename() { state.user.name = 'b' }
</script>`
    })
    expect(result.errors).toEqual([])
    const { options } = await loadWeChatRegistration(output, 'pages/collection/index', 'Page')
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, 'onLoad')
    await flushWeChatWatchers()

    setData.mockClear()
    instance.push()
    await flushWeChatWatchers()
    expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ 'state.list': [1, 2], items: [1, 2] }])

    setData.mockClear()
    instance.rename()
    await flushWeChatWatchers()
    expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ 'state.user.name': 'b', user: { name: 'b' } }])
    expect(instance.data.changes).toBe(0)
  })

  it('浅相等、结构未变的新 computed 集合不重复发布，也不触发 watcher', async () => {
    const { result, output } = await createTempProject({
      'pages/fresh/index.vue': `<template><view>{{ evens }} {{ summary }}</view></template>
<script setup>
import { ref, computed, watch } from 'vue'
const arr = ref([1, 2, 3])
const log = ref([])
const evens = computed(() => arr.value.filter(n => n % 2 === 0))
const summary = computed(() => ({ count: evens.value.length }))
watch(evens, v => { log.value = log.value.concat('evens:' + v.join()) })
watch(summary, v => { log.value = log.value.concat('count:' + v.count) })
function noop() { log.value = log.value.concat('noop') }
function equal() { arr.value = [1, 2, 3, 5] }
function add() { arr.value = arr.value.concat(4) }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options } = await loadWeChatRegistration(output, 'pages/fresh/index', 'Page')
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    const patches = () => setData.mock.calls.map(([patch]) => patch)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      runWeChatLifecycle(instance, 'onLoad')
      await flushWeChatWatchers()
      setData.mockClear()
      instance.noop()
      await flushWeChatWatchers()
      expect(instance.data.log).toEqual(['noop'])
      expect(patches()).toEqual([{ log: ['noop'] }])

      setData.mockClear()
      instance.equal()
      await flushWeChatWatchers()
      expect(instance.data.log).toEqual(['noop'])
      expect(patches()).toEqual([{ arr: [1, 2, 3, 5] }])

      setData.mockClear()
      instance.add()
      await flushWeChatWatchers()
      expect(instance.data.log).toEqual(['noop', 'evens:2,4', 'count:2'])
      expect(patches()).toEqual([{
        arr: [1, 2, 3, 5, 4], evens: [2, 4], summary: { count: 2 }, log: ['noop', 'evens:2,4', 'count:2']
      }])
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('16 轮'))
    } finally {
      warn.mockRestore()
    }
  })

  it.each([
    ['Page', 'pages/change-matrix/index', 'onLoad'],
    ['Component', 'components/ChangeMatrix', 'attached']
  ] as const)('%s：computed 身份、视图发布和 watcher 通知矩阵', async (registration, path, lifecycle) => {
    const { result, output } = await createTempProject({
      [path + '.vue']: `<template>
  <view v-for="todo in visible" :key="todo.title">{{ todo.done }}</view>
  <view>{{ info }} {{ items }} {{ user }} {{ evens }} {{ chain }} {{ rows }} {{ when }} {{ pair }} {{ size }}</view>
</template>
<script setup>
import { reactive, ref, computed, watch } from 'vue'
const state = reactive({ todos: [
  { title: 'a', show: true, done: false },
  { title: 'b', show: true, done: false }
], user: { name: 'a' } })
const arr = ref([1, 2])
const numbers = reactive([1])
const n = ref(1)
const m = ref(3)
const other = ref(0)
const left = ref(0)
const right = ref(0)
const calls = ref([])
const items = computed(() => state.todos)
const user = computed(() => state.user)
const visible = computed(() => state.todos.filter(t => t.show))
const info = computed(() => ({ user: state.user, n: state.todos.length }))
const evens = computed(() => arr.value.filter(x => x % 2 === 0))
const dbl = computed(() => n.value * 2)
const chain = computed(() => dbl.value + 1)
const rows = computed(() => state.todos.map(t => ({ ...t, label: t.title.toUpperCase() })))
const when = computed(() => new Date(n.value))
const pair = computed(() => [[n.value], 1])
const size = computed(() => numbers.length)
function record(s) { calls.value = [...calls.value, s] }
watch(items, () => record('items'))
watch(user, () => record('user'))
watch(visible, () => record('visible'))
watch(info, () => record('info'))
watch(evens, () => record('evens'))
watch(visible, () => record('deepVisible'), { deep: true })
watch(info, () => record('deepInfo'), { deep: true })
watch(n, (next, old) => record('ref:' + old + '->' + next))
watch(n, next => record('sync:' + next), { flush: 'sync' })
watch(() => [n.value, m.value], () => record('getter'))
watch([dbl, m], () => record('multi'))
watch(chain, next => record('chain:' + next))
watch(rows, () => record('rows'))
watch(when, next => record('when:' + next.getTime()))
watch(pair, () => record('pair'))
watch(size, () => record('size'))
watch(left, () => { right.value++ })
watch(right, () => { left.value++ })
function push() { state.todos.push({ title: 'c', show: true, done: false }) }
function pushNumber() { numbers.push(2) }
function toggle() { state.todos[0].done = true }
function rename() { state.user.name = 'b' }
function replaceEqual() { arr.value = [1, 2] }
function replaceDifferent() { arr.value = [1, 2, 4] }
function hide() { state.todos[1].show = false }
function unrelated() { other.value++ }
function incrementTwice() { n.value++; n.value++ }
function loop() { left.value++ }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options, wxml } = await loadWeChatRegistration(output, path, registration)
    expect(wxml).toContain('wx:for="{{visible}}"')
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      runWeChatLifecycle(instance, lifecycle)
      await flushWeChatWatchers()
      expect(instance.data.calls).toEqual([])
      expect(setData.mock.calls.map(([patch]) => patch)).toEqual([
        expect.objectContaining({ dbl: 2, chain: 3 })
      ])

      const scenarios = [
        { method: 'push', patches: { items: expect.arrayContaining([expect.objectContaining({ title: 'c' })]) },
          callbacks: ['visible', 'info', 'deepVisible', 'deepInfo', 'rows'] },
        { method: 'pushNumber', patches: { size: 2 }, callbacks: ['size'] },
        { method: 'toggle', patches: {
          visible: expect.arrayContaining([expect.objectContaining({ title: 'a', done: true })]),
          rows: expect.arrayContaining([expect.objectContaining({ title: 'a', done: true, label: 'A' })])
        }, callbacks: ['deepVisible', 'rows'] },
        { method: 'rename', patches: { user: { name: 'b' }, info: { user: { name: 'b' }, n: 3 } },
          callbacks: ['deepInfo'] },
        { method: 'replaceEqual', patches: { arr: [1, 2] }, callbacks: [] },
        { method: 'replaceDifferent', patches: { evens: [2, 4] }, callbacks: ['evens'] },
        { method: 'hide', patches: { visible: [
          { title: 'a', show: true, done: true }, { title: 'c', show: true, done: false }
        ] }, callbacks: ['visible', 'deepVisible', 'rows'] },
        { method: 'unrelated', patches: { other: 1 }, callbacks: [] },
        { method: 'incrementTwice', patches: { dbl: 6, chain: 7, when: new Date(3), pair: [[3], 1] },
          callbacks: ['sync:2', 'sync:3', 'ref:1->3', 'getter', 'multi', 'chain:7', 'when:3', 'pair'], sync: ['sync:2', 'sync:3'] }
      ]
      for (const { method, patches, callbacks, sync } of scenarios) {
        const before = instance.data.calls.length
        setData.mockClear()
        instance[method]()
        expect(instance.data.calls.slice(before), method).toEqual(sync ?? [])
        await flushWeChatWatchers()
        expect([...instance.data.calls.slice(before)].sort(), method).toEqual([...callbacks].sort())
        expect(setData.mock.calls.map(([patch]) => patch), method).toEqual([expect.objectContaining(patches)])
        if (method === 'replaceEqual') expect(setData.mock.calls[0]![0]).not.toHaveProperty('evens')
        if (!sync) {
          expect(setData.mock.calls.filter(([patch]) => 'dbl' in patch || 'chain' in patch || 'when' in patch || 'pair' in patch), method).toEqual([])
        }
        if (method === 'unrelated') expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ other: 1 }])
        expect(warn, method).not.toHaveBeenCalled()
        expect(instance.viewData, method).toEqual(instance.data)
      }

      setData.mockClear()
      instance.loop()
      await flushWeChatWatchers()
      expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ left: 17, right: 16 }])
      expect(instance.data).toMatchObject({ left: 17, right: 16 })
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('16 轮'))
    } finally {
      warn.mockRestore()
    }
  })

  it('Component：父级属性更新发布直接和传递 computed，再通知 watcher', async () => {
    const { result, output } = await createTempProject({
      'components/ComputedProp.vue': `<template><view>{{ count }} {{ label }}</view></template>
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
const props = defineProps<{ list: number[]; title: string; profile: { name: string }; unused: string }>()
const hits = ref(0)
const big = computed(() => props.list.filter(x => x > 1))
const count = computed(() => big.value.length)
const label = computed(() => props.title.toUpperCase())
const displayName = computed(() => props.profile.name)
watch(big, () => { hits.value++ })
watch(() => props.list, () => { if (count.value === 1) hits.value += 10 })
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options } = await loadWeChatRegistration(output, 'components/ComputedProp', 'Component')
    expect(Object.keys(options.observers).sort()).toEqual(['list', 'profile', 'title'])
    const instance = createWeChatInstance(options, { list: [], title: 'a', profile: { name: 'first' } })
    const setData = instance.setData
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      options.observers.list.call(instance)
      expect(setData).not.toHaveBeenCalled()
      runWeChatLifecycle(instance, 'attached')
      await flushWeChatWatchers()
      setData.mockClear()
      instance.data.list = instance.properties.list = [1, 5]
      options.observers.list.call(instance)
      expect(setData).not.toHaveBeenCalled()
      expect(instance.data).toMatchObject({ big: [5], count: 1, hits: 0 })
      await flushWeChatWatchers()
      expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ big: [5], count: 1, hits: 11 }])
      setData.mockClear()
      instance.data.title = instance.properties.title = 'b'
      options.observers.title.call(instance)
      await flushWeChatWatchers()
      expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ label: 'B' }])
      setData.mockClear()
      instance.data.profile = instance.properties.profile = { name: 'second' }
      options.observers.profile.call(instance)
      await flushWeChatWatchers()
      expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ displayName: 'second' }])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it.each([
    ['Page', 'pages/computed/index', 'onLoad'],
    ['Component', 'components/Computed', 'attached']
  ] as const)('%s：块体 computed 和可写 computed 共用原生函数编译', async (registration, path, lifecycle) => {
    const { result, output } = await createTempProject({
      [path + '.vue']: `<template><view>{{ block }} {{ writable }} {{ doubled }}</view></template>
<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
const state = reactive({ list: [1, 2], n: 1, label: 'ok' })
const hits = ref(0)
const block = computed(() => {
  const { list } = state
  const matched = /^ok$/.test(state?.label)
  let sum = 0
  for (const value of [...list]) sum += value
  return matched ? sum + list.map(function(state) { return state + list.length })[0] : 0
})
const writable = computed({
  get: () => state.n + 1,
  set(value: number) { state.n = value - 1 }
})
const doubled = computed({
  get() { return writable.value * 2 },
  set: (value: number) => { writable.value = value / 2 }
})
watch(doubled, () => { hits.value++ })
function push() { state.list.push(3) }
function assign() { doubled.value = 20 }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options, js } = await loadWeChatRegistration(output, path, registration)
    expect(js).toContain('const {')
    expect(js).not.toContain('return const')
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, lifecycle)
    expect(instance.data).toMatchObject({ block: 6, writable: 2, doubled: 4, hits: 0 })
    await flushWeChatWatchers()
    setData.mockClear()
    instance.push()
    expect(instance.data.block).toBe(10)
    instance.assign()
    await flushWeChatWatchers()
    expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{
      'state.list': [1, 2, 3], 'state.n': 9, block: 10, writable: 10, doubled: 20, hits: 1
    }])
    expect(instance.data.hits).toBe(1)
  })

  it('无法编译的 computed 语法报告文件、行号和节点类型', async () => {
    const path = 'pages/invalid-computed/index.vue'
    const { result } = await createTempProject({
      [path]: `<template><view>{{ label }}</view></template>
<script setup lang="ts">
import { computed } from 'vue'
const label = computed(() => {
  enum Status { Ready }
  return Status.Ready
})
</script>`
    })
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        file: expect.stringContaining(path),
        message: expect.stringContaining(path + ':5: 原生函数不支持 TSEnumDeclaration')
      })
    ]))
  })

  it('不支持的 computed options 显式降级并报告位置', async () => {
    const path = 'pages/computed-options/index'
    const errors = vi.spyOn(logger, 'error')
    const project = createTempProject({
      [path + '.vue']: `<template><view>{{ label }}</view></template>
<script setup>
import { computed } from 'vue'
const read = () => 'x'
const label = computed({ get: read, set() {} })
</script>`
    })
    const { result, output } = await project.finally(() => {
      const count = errors.mock.calls.length
      errors.mockRestore()
      expect(count).toBe(0)
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([expect.objectContaining({
      file: expect.stringContaining(path + '.vue'), line: 5,
      message: expect.stringContaining('computed 仅支持内联 getter')
    })])
    const { options } = await loadWeChatRegistration(output, path, 'Page')
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.label.value).toBeNull()
  })

  it.each([
    ['Page', 'pages/nested-ref/index', 'onLoad'],
    ['Component', 'components/NestedRef', 'attached']
  ] as const)('%s：深 ref、浅 ref、属性别名和动态键参与静态失效', async (registration, path, lifecycle) => {
    const { result, output } = await createTempProject({
      [path + '.vue']: `<template><view>{{ summary }} {{ value }} {{ aliased }}</view></template>
<script setup>
import { computed, reactive, ref, shallowRef, toRef, toRefs, watch } from 'vue'
const form = ref({ name: 'a', deep: { n: 1 } })
const list = ref([1])
const shallow = shallowRef({ name: 'a' })
const state = reactive({ x: 1, y: 2, user: { name: 'a' } })
const key = ref('x')
const { x } = toRefs(state)
const y = toRef(state, 'y')
const nameRef = toRef(state.user, 'name')
const summary = computed(() => form.value.name + form.value.deep.n + list.value.length)
const value = computed(() => state[key.value])
const aliased = computed(() => x.value + y.value + nameRef.value)
const shallowName = computed(() => shallow.value.name)
const hits = ref(0)
watch(summary, () => { hits.value++ })
function rename() { form.value.name = 'b' }
function nested() { form.value.deep.n = 3 }
function push() { list.value.push(2) }
function shallowEdit() { shallow.value.name = 'b' }
function shallowReplace() { shallow.value = { name: 'c' } }
function aliasWrite() { x.value++; y.value += 2; nameRef.value = 'b' }
function chooseKey() { key.value = 'y' }
function dynamicWrite() { state[key.value] = 9 }
function replace() { const old = form.value; form.value = { name: 'c', deep: { n: 4 } }; old.name = 'stale' }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options } = await loadWeChatRegistration(output, path, registration)
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      runWeChatLifecycle(instance, lifecycle)
      expect(instance.data).toMatchObject({ summary: 'a11', aliased: '3a', shallowName: 'a', value: 1 })
      await flushWeChatWatchers()
      const scenarios = [
        ['rename', [{ 'form.name': 'b' }, { summary: 'b11' }, { hits: 1 }]],
        ['nested', [{ 'form.deep.n': 3 }, { summary: 'b31' }, { hits: 2 }]],
        ['push', [{ list: [1, 2] }, { summary: 'b32' }, { hits: 3 }]],
        ['shallowEdit', []],
        ['shallowReplace', [{ shallow: { name: 'c' } }, { shallowName: 'c' }]],
        ['aliasWrite', [{ 'state.x': 2 }, { 'state.y': 4 }, { 'state.user.name': 'b' }, { aliased: '6b' }]],
        ['chooseKey', [{ value: 4 }]],
        ['dynamicWrite', [{ 'state.y': 9 }, { value: 9 }, { aliased: '11b' }]],
        ['replace', [{ form: { name: 'c', deep: { n: 4 } } }, { summary: 'c42' }, { hits: 4 }]]
      ] as const
      for (const [method, patches] of scenarios) {
        setData.mockClear()
        instance[method]()
        await flushWeChatWatchers()
        const expected = Object.assign({}, ...patches)
        expect(setData.mock.calls.map(([patch]) => patch), method).toEqual(
          !patches.length ? [] : [method === 'replace' ? expected : expect.objectContaining(expected)]
        )
        expect(warn, method).not.toHaveBeenCalled()
      }
    } finally {
      warn.mockRestore()
    }
  })

  it('computed 无法静态提取依赖时带行号告警并保留更新', async () => {
    const { result, output } = await createTempProject({
      'pages/dynamic/index.vue': `<template><view>{{ result }}</view></template>
<script setup>
import { computed, ref } from 'vue'
const n = ref(1)
function read() { return n.value * 2 }
const result = computed(() => read())
function inc() { n.value++ }
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([expect.objectContaining({
      file: expect.stringContaining('pages/dynamic/index.vue'), line: 6,
      message: expect.stringContaining('computed result 无法提取完整静态依赖')
    })])
    const { options } = await loadWeChatRegistration(output, 'pages/dynamic/index', 'Page')
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, 'onLoad')
    await flushWeChatWatchers()
    setData.mockClear()
    instance.inc()
    expect(instance.data.result).toBe(4)
    await flushWeChatWatchers()
    expect(setData.mock.calls.map(([patch]) => patch)).toEqual([{ n: 2, result: 4 }])
  })

  it('watchEffect 与组件 props watch 会映射到 setData/observers 并在 detached 自动清理', async () => {
    const { result, output } = await createTempProject({
      'components/PropWatcher.vue': `
        <template>
          <button id="bump" @click="bump">{{ summary }}</button>
        </template>
        <script setup lang="ts">
        import { ref, computed, watch, watchEffect } from 'vue'

        const props = defineProps<{ title: string }>()
        const count = ref(1)
        const double = computed(() => count.value * 2)
        const summary = ref('')
        const propHistory = ref<string[]>([])
        const disposed = ref(0)

        watchEffect((onCleanup) => {
          summary.value = props.title + ':' + String(double.value)
          onCleanup(() => {
            disposed.value += 1
          })
        })

        watch(() => props.title, (next, prev) => {
          propHistory.value = [...propHistory.value, String(prev) + '->' + String(next)]
        })

        function bump() { count.value += 1 }
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const { options, wxml } = await loadWeChatRegistration(output, 'components/PropWatcher', 'Component')
    expect(typeof options.observers?.title).toBe('function')

    const instance = createWeChatInstance(options, { title: 'init' })
    runWeChatLifecycle(instance, 'attached')

    expect(instance.data.summary).toBe('init:2')
    expect(instance.data.disposed).toBe(0)

    dispatchWeChatEvent(instance, wxml, '#bump', 'tap')
    await Promise.resolve()
    expect(instance.data.summary).toBe('init:4')
    expect(instance.data.disposed).toBe(1)

    // 模拟微信小程序父组件更新 prop 触发 observers.title
    instance.properties.title = 'updated'
    instance.data.title = 'updated'
    options.observers.title.call(instance)
    await Promise.resolve()
    expect(instance.data.summary).toBe('updated:4')
    expect(instance.data.propHistory).toEqual(['init->updated'])

    // detached 自动停止并执行 cleanup
    runWeChatLifecycle(instance, 'detached')
    expect(instance.data.disposed).toBe(3)
  })

  it('支持跨文件本地 composable 模块静态展开并拒绝第三方包 composable', async () => {
    const { result, output } = await createTempProject({
      'composables/useCounter.ts': `
        import { shallowRef, reactive, computed } from 'vue'

        export function useCounter(seed: number) {
          const count = shallowRef(seed)
          const meta = reactive({ steps: 0 })
          const doubled = computed(() => count.value * 2)
          const add = (delta: number) => {
            count.value += delta
            meta.steps += 1
          }
          return { count, meta, doubled, add }
        }
      `,
      'pages/composable/index.vue': `
        <template>
          <button id="addA" @click="addA(3)">{{ a }}:{{ doubleA }}</button>
          <button id="addB" @click="addB(5)">{{ b }}:{{ doubleB }}</button>
        </template>
        <script setup lang="ts">
        import { useCounter } from '../../composables/useCounter'

        const { count: a, doubled: doubleA, add: addA } = useCounter(2)
        const { count: b, doubled: doubleB, add: addB } = useCounter(10)
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/composable/index', 'Page')
    expect(js).not.toContain('useCounter')

    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data.a).toBe(2)
    expect(instance.data.doubleA).toBe(4)
    expect(instance.data.b).toBe(10)
    expect(instance.data.doubleB).toBe(20)

    dispatchWeChatEvent(instance, wxml, '#addA', 'tap')
    expect(instance.data.a).toBe(5)
    expect(instance.data.doubleA).toBe(10)
    expect(instance.data.b).toBe(10)

    dispatchWeChatEvent(instance, wxml, '#addB', 'tap')
    expect(instance.data.b).toBe(15)
    expect(instance.data.doubleB).toBe(30)

    // 第三方包 composable 必须报错而不是静默忽略
    const bad = await createTempProject({
      'pages/bad/index.vue': `
        <template><view>{{ x }}</view></template>
        <script setup lang="ts">
        import { useExternal } from '@vueuse/core'
        const { x } = useExternal()
        </script>
      `
    })
    expect(bad.result.errors.some(err => err.message.includes('无法静态编译 composable'))).toBe(true)
  })

  it('跨页共享模块级 ref 和 reactive，并在卸载后停止同步该页面', async () => {
    const page = (count: string) => `<template><button id="add" @tap="add">{{ ${count} }}:{{ meta.steps }}:{{ doubled }}</button></template>
<script setup>
import { useShared } from '../shared'
const { count: ${count}, meta, doubled, add } = useShared()
</script>`
    const { result, output } = await createTempProject({
      'shared.ts': `import { ref as state, reactive, computed } from 'vue'
const count = state(0)
const meta = reactive({ steps: 0 })
export function useShared() {
  const doubled = computed(() => count.value * 2)
  function add() { count.value++; meta.steps++ }
  return { count, meta, doubled, add }
}`,
      'pages/shared.vue': page('countA'),
      'pages/shared-peer.vue': page('countB')
    })
    expect(result.errors).toEqual([])
    const cache = new Map()
    const a = await loadWeChatRegistration(output, 'pages/shared', 'Page', cache)
    const b = await loadWeChatRegistration(output, 'pages/shared-peer', 'Page', cache)
    expect(a.js).not.toContain('useShared')
    const first = createWeChatInstance(a.options)
    runWeChatLifecycle(first, 'onLoad')
    dispatchWeChatEvent(first, a.wxml, '#add', 'tap')
    const peer = createWeChatInstance(b.options)
    runWeChatLifecycle(peer, 'onLoad')
    expect(peer.data).toMatchObject({ countB: 1, meta: { steps: 1 }, doubled: 2 })
    dispatchWeChatEvent(peer, b.wxml, '#add', 'tap')
    expect(first.data).toMatchObject({ countA: 2, meta: { steps: 2 }, doubled: 4 })
    runWeChatLifecycle(peer, 'onUnload')
    dispatchWeChatEvent(first, a.wxml, '#add', 'tap')
    expect(peer.data).toMatchObject({ countB: 2, meta: { steps: 2 }, doubled: 4 })
    const reopened = createWeChatInstance(b.options)
    runWeChatLifecycle(reopened, 'onLoad')
    expect(reopened.data).toMatchObject({ countB: 3, meta: { steps: 3 }, doubled: 6 })
  })

  it('将 composable 的生命周期编入当前实例的原生 Page 钩子', async () => {
    const { result, output } = await createTempProject({
      'page-hooks.ts': `import { ref, onMounted, onUnmounted } from 'vue'
import { onLoad, onShow as show, onReady, onHide, onPullDownRefresh } from '@dcloudio/uni-app'
export function usePageHooks() {
  const log = ref('')
  function hide() { log.value += ':hide' }
  onLoad(query => log.value = query.label)
  onMounted(() => { log.value += ':ready' })
  onReady(() => { log.value += ':native-ready' })
  onMounted(() => { log.value += ':mounted' })
  show(() => { log.value += ':show' })
  onHide(hide)
  onPullDownRefresh(() => { log.value += ':refresh' })
  onUnmounted(() => { log.value += ':unload' })
  return { log }
}`,
      'pages/pagehooks.vue': `<template><view>{{ log }}</view></template>
<script setup>
import { usePageHooks } from '../page-hooks'
const { log } = usePageHooks()
</script>`
    })
    expect(result.errors).toEqual([])
    const { options, js } = await loadWeChatRegistration(output, 'pages/pagehooks', 'Page')
    expect(js).not.toMatch(/usePageHooks|@dcloudio/)
    expect(JSON.parse(await readFile(join(output, 'pages/pagehooks.json'), 'utf8')).enablePullDownRefresh).toBe(true)
    const first = createWeChatInstance(options)
    const second = createWeChatInstance(options)
    runWeChatLifecycle(first, 'onLoad', { label: 'first' })
    runWeChatLifecycle(second, 'onLoad', { label: 'second' })
    for (const hook of ['onShow', 'onReady', 'onHide', 'onPullDownRefresh', 'onUnload']) {
      runWeChatLifecycle(first, hook)
    }
    expect(first.data.log).toBe('first:show:ready:native-ready:mounted:hide:refresh:unload')
    expect(second.data.log).toBe('second')
  })

  it('在 SFC 实际调用行诊断无法展开的 composable', async () => {
    const { result } = await createTempProject({
      'page-hooks.ts': `import { ref, onMounted } from 'vue'
export function usePageHooks() {
  const count = ref(0)
  if (count.value) onMounted(() => count.value++)
  return { count }
}`,
      'pages/unsupported.vue': `<template>
  <view>{{ count }}</view>
</template>

<script setup>
import { usePageHooks } from '../page-hooks'

const { count } = usePageHooks()
</script>`
    })
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.message).toMatch(/unsupported\.vue:8: 无法静态编译 composable.*构建已停止.*<script setup>/)
  })

  it('不取返回值的生命周期 composable 编入原生 Component 的 lifetimes', async () => {
    const { result, output } = await createTempProject({
      'hooks.ts': `import { onMounted, onUnmounted } from 'vue'
export function useHooks() {
  onMounted(() => wx.record('attached'))
  onUnmounted(() => wx.record('detached'))
}`,
      'components/probe.vue': `<template><view /></template>
<script setup>
import { useHooks } from '../hooks'
useHooks()
</script>`,
      'pages/index.vue': `<template><Probe /></template>
<script setup>import Probe from '../components/probe.vue'</script>`
    })
    expect(result.errors).toEqual([])
    const record = vi.fn()
    const { options } = await loadWeChatRegistration(output, 'components/probe', 'Component', new Map(), { wx: { record } })
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'attached')
    expect(record).not.toHaveBeenCalled()
    runWeChatLifecycle(instance, 'ready')
    runWeChatLifecycle(instance, 'detached')
    expect(record.mock.calls).toEqual([['attached'], ['detached']])
  })

  it('支持 shallowRef/toRef/toRefs/readonly/unref/toValue/isRef/markRaw/toRaw/nextTick 原生映射', async () => {
    const { result, output } = await createTempProject({
      'pages/helpers/index.vue': `
        <template>
          <button id="run" @click="run">{{ count }}:{{ name }}:{{ roCount }}</button>
        </template>
        <script setup lang="ts">
        import {
          shallowRef,
          reactive,
          toRef,
          toRefs,
          readonly,
          unref,
          toValue,
          isRef,
          markRaw,
          toRaw,
          nextTick
        } from 'vue'

        const count = shallowRef(1)
        const state = reactive({ name: 'alice', score: 10 })
        const { name, score } = toRefs(state)
        const doubleScore = toRef(() => state.score * 2)
        const roCount = readonly(count)
        const rawConfig = markRaw({ tag: 'v1' })
        const checks = shallowRef('')

        function run() {
          score.value = 25
          name.value = 'bob'
          count.value = unref(count) + toValue(() => 2)
          const rawVal = toRaw(count.value)
          const flag = isRef(count) && !isRef(state)
          nextTick(() => {
            checks.value = String(flag) + ':' + String(rawVal) + ':' + String(doubleScore.value) + ':' + rawConfig.tag
          })
        }
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/helpers/index', 'Page')
    expect(js).not.toContain('shallowRef(')
    expect(js).not.toContain('toRefs(')
    expect(js).not.toContain('toRef(')
    expect(js).toContain('this._nextTick')

    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data.count).toBe(1)
    expect(instance.data.name).toBe('alice')
    expect(instance.data.roCount).toBe(1)

    dispatchWeChatEvent(instance, wxml, '#run', 'tap')
    await flushWeChatWatchers()

    expect(instance.data.state.score).toBe(25)
    expect(instance.data.state.name).toBe('bob')
    expect(instance.data.name).toBe('bob')
    expect(instance.data.count).toBe(3)
    expect(instance.data.roCount).toBe(3)
    expect(instance.data.checks).toBe('true:3:50:v1')
  })

  it('静态父子组件 provide/inject 支持响应式更新与默认值回退', async () => {
    const { result, output } = await createTempProject({
      'components/ThemedBox.vue': `
        <template>
          <button id="read" @click="read">{{ theme }}:{{ label }}</button>
        </template>
        <script setup lang="ts">
        import { ref, inject } from 'vue'

        const theme = inject('theme', 'light')
        const label = ref('')
        const initial = ref(theme + '!')
        const dashed = inject('theme-mode', 'auto')
        const underscored = inject('theme_mode', 'default')
        const raw = inject('raw')
        function read() {
          label.value = 'used:' + theme
        }
        </script>
      `,
      'pages/host/index.vue': `
        <template>
          <view>
            <ThemedBox v-if="1 > 0" />
          </view>
        </template>
        <script setup lang="ts">
        import { ref, provide } from 'vue'
        import ThemedBox from '../../components/ThemedBox.vue'

        const theme = ref('dark')
        provide('theme', theme)
        provide('theme-mode', 'contrast')
        provide('theme_mode', 'automatic')
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const modules = new Map<string, { exports: unknown }>()
    const parent = await loadWeChatRegistration(output, 'pages/host/index', 'Page', modules)
    const parentInstance = createWeChatInstance(parent.options)
    runWeChatLifecycle(parentInstance, 'onLoad')
    const packet = readInjectionPacket(parent.wxml, parentInstance.data)
    expect(packet).toEqual({
      fmpKeys: ['k_theme', 'k_theme_2d_mode', 'k_theme_5f_mode'],
      k_theme: expect.stringMatching(/^fmpProvider_/), k_theme_2d_mode: 'contrast', k_theme_5f_mode: 'automatic',
      fmpFunctions: { k_theme: 'o', k_theme_2d_mode: false, k_theme_5f_mode: false }
    })
    expect(await readFile(join(output, 'runtime-injection.js'), 'utf8')).not.toContain('function attachNativeWatchers')

    const child = await loadWeChatRegistration(output, 'components/ThemedBox', 'Component', modules)
    expect(child.options.properties.fmpInject.type.name).toBe('Object')

    // 传入父组件 provide 值
    const withParent = createWeChatInstance(child.options, { fmpInject: { ...packet, k_raw: 42 } })
    runWeChatLifecycle(withParent, 'attached')
    expect(withParent.data.theme).toBe('dark')
    expect(withParent.data.initial).toBe('dark!')
    expect(withParent.data.raw).toBe(42)
    dispatchWeChatEvent(withParent, child.wxml, '#read', 'tap')
    expect(withParent.data.label).toBe('used:dark')

    // 模拟父组件更新 theme
    parentInstance.theme.value = 'solarized'
    await flushWeChatWatchers()
    expect(withParent.data.theme).toBe('solarized')

    // 未传入时回退到 inject 默认值
    const withDefault = createWeChatInstance(child.options)
    runWeChatLifecycle(withDefault, 'attached')
    expect(withDefault.data.theme).toBe('light')
    expect(withDefault.data.initial).toBe('light!')
    expect(withDefault.data.dashed).toBe('auto')
    expect(withDefault.data.underscored).toBe('default')
  })

  it('reads an injected ref fallback and recomputes when the provider value changes', async () => {
    const { result, output } = await createTempProject({
      'components/ColorLeaf.vue': `
        <template><view>{{ color }} {{ doubled }}</view></template>
        <script setup lang="ts">
        import { inject, ref, computed } from 'vue'
        const color = inject('color', ref('none'))
        const doubled = computed(() => color.value + color.value)
        const optional = computed(() => color?.value)
        </script>
      `
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options } = await loadWeChatRegistration(output, 'components/ColorLeaf', 'Component')
    const leaf = createWeChatInstance(options)
    runWeChatLifecycle(leaf, 'attached')
    expect(leaf.data).toMatchObject({ color: 'none', doubled: 'nonenone', optional: 'none' })
    setWeChatProperties(leaf, { fmpInject: { k_color: 'red' } })
    expect(leaf.data).toMatchObject({ color: 'red', doubled: 'redred', optional: 'red' })
    setWeChatProperties(leaf, { fmpInject: {} })
    expect(leaf.data).toMatchObject({ color: 'none', doubled: 'nonenone', optional: 'none' })
  })

  it('reports source lines for injected writes and runs the remaining handler', async () => {
    const { result, output } = await createTempProject({
      'components/ReadOnlyLeaf.vue': `<template><view @tap="bump">{{ count }}</view></template>
<script setup lang="ts">
import { inject, ref } from 'vue'
const a = inject('a', ref(1))
const b = inject('b')
const count = ref(0)
function bump() {
  a.value = 9
  b.value++
  count.value++
}
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.objectContaining({ line: 8, message: expect.stringContaining('注入值 "a" 为只读') }),
      expect.objectContaining({ line: 9, message: expect.stringContaining('注入值 "b" 为只读') })
    ])
    const { options, wxml } = await loadWeChatRegistration(output, 'components/ReadOnlyLeaf', 'Component')
    const leaf = createWeChatInstance(options)
    setWeChatProperties(leaf, { fmpInject: { k_b: 2 } })
    runWeChatLifecycle(leaf, 'attached')
    dispatchWeChatEvent(leaf, wxml, 'view', 'tap')
    expect(leaf.data).toMatchObject({ a: 1, b: 2, count: 1 })
  })

  it('initializes ref and shallowRef injection fallbacks from setup values and objects', async () => {
    const { result, output } = await createTempProject({
      'components/RefDefaults.vue': `<template><view>{{ total }}</view></template>
<script setup lang="ts">
import { computed, inject, ref, shallowRef as shallow } from 'vue'
const seed = 5
const offset = ref(2)
const b = inject('b', ref(seed))
const c = inject('c', shallow({ k: 1 }))
const d = inject('d', ref(seed + offset.value))
const total = computed(() => b.value + c.value.k + d.value)
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options } = await loadWeChatRegistration(output, 'components/RefDefaults', 'Component')
    const leaf = createWeChatInstance(options)
    runWeChatLifecycle(leaf, 'attached')
    expect(leaf.data).toMatchObject({ b: 5, c: { k: 1 }, d: 7, total: 13 })
    setWeChatProperties(leaf, { fmpInject: { k_b: 10, k_c: { k: 3 } } })
    expect(leaf.data.total).toBe(20)
    setWeChatProperties(leaf, { fmpInject: {} })
    expect(leaf.data.total).toBe(13)
  })

  it('拒绝与依赖注入属性命名空间冲突的用户 prop', async () => {
    const { result } = await createTempProject({
      'components/Conflict.vue': `<template><view /></template>
        <script setup lang="ts">
        defineProps<{ fmpInject: string }>()
        </script>`
    })

    expect(result.errors.map(error => error.message).join('\n')).toContain('属性 fmpInject 是保留的 provide/inject 属性')
  })

  it('透传祖先注入并保留最近 provider；插槽中的组件经 relations 取最近 provider', async () => {
    const { result, output } = await createTempProject({
      'pages/tree/index.vue': `<template>
  <Mid>
    <Leaf id="slotted" />
    <Leaf id="also-slotted" />
  </Mid>
</template>
<script setup>
import { provide } from 'vue'
import Mid from '../../components/Mid.vue'
import Leaf from '../../components/Leaf.vue'
provide('theme', 'dark')
provide('size', 3)
</script>`,
      'components/Mid.vue': `<template><Leaf /><slot /></template>
<script setup>
import { provide } from 'vue'
import Leaf from './Leaf.vue'
provide('size', 9)
</script>`,
      'components/Leaf.vue': `<template><view>{{ theme }} {{ size }}</view></template>
<script setup>
import { inject } from 'vue'
const theme = inject('theme', 'none')
const size = inject('size')
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const runtimeModules = new Map<string, { exports: unknown }>()
    const page = await loadWeChatRegistration(output, 'pages/tree/index', 'Page', runtimeModules)
    const mid = await loadWeChatRegistration(output, 'components/Mid', 'Component', runtimeModules)
    const leaf = await loadWeChatRegistration(output, 'components/Leaf', 'Component', runtimeModules)
    const inlineWxs = [page.wxml, mid.wxml].flatMap(wxml =>
      [...wxml.matchAll(/<wxs module="fmpInjection">([^]*?)<\/wxs>/g)].map(match => match[1]!)
    )
    expect(inlineWxs).toHaveLength(2)
    for (const source of [...inlineWxs, await readFile(join(output, 'helpers.wxs'), 'utf8')]) expectWxsSyntax(source)
    expect(page.wxml.match(/<leaf[^>]*fmp-inject/gi)).toHaveLength(2)
    const parentPacket = readInjectionPacket(page.wxml, createWeChatInstance(page.options).data)
    const midInstance = createWeChatInstance(mid.options, { fmpInject: parentPacket })
    const childPacket = readInjectionPacket(mid.wxml, midInstance.data)
    expect(childPacket).toEqual({ fmpKeys: ['k_theme', 'k_size'], k_theme: 'dark', k_size: 9 })
    const instance = createWeChatInstance(leaf.options, { fmpInject: childPacket })
    runWeChatLifecycle(instance, 'attached')
    expect(instance.data).toMatchObject({ theme: 'dark', size: 9 })

    // 插槽中的 Leaf 拿到页面作用域的 packet，最近的 Mid 通过 relations 覆盖 size。
    const slotted = createWeChatInstance(leaf.options, { fmpInject: parentPacket })
    runWeChatLifecycle(slotted, 'attached')
    expect(slotted.data).toMatchObject({ theme: 'dark', size: 3 })
    runWeChatLifecycle(midInstance, 'attached')
    const unlink = linkWeChatRelations(slotted, [midInstance])
    expect(slotted.data).toMatchObject({ theme: 'dark', size: 9 })
    unlink()
    expect(slotted.data).toMatchObject({ theme: 'dark', size: 3 })
  })

  it('diagnoses an injection available through caller slots but not through private templates', async () => {
    const { result, output } = await createTempProject({
      'pages/tree/index.vue': `<template>
  <Group>
    <Wrap><Leaf /></Wrap>
  </Group>
</template>
<script setup>
import { provide } from 'vue'
import Group from '../../components/Group.vue'
import Wrap from '../../components/Wrap.vue'
import Leaf from '../../components/Leaf.vue'
provide('other', 'from page')
</script>`,
      'components/Group.vue': `<template><view><slot /></view></template>
<script setup>
import { provide } from 'vue'
provide('group', 'from group')
</script>`,
      'components/Wrap.vue': `<template><view><Leaf /><slot /></view></template>
<script setup>
import Leaf from './Leaf.vue'
</script>`,
      'components/Leaf.vue': `<template><view>{{ group }} {{ other }}</view></template>
<script setup>
import { inject } from 'vue'
const group = inject('group', 'fallback')
const other = inject('other')
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([expect.objectContaining({
      file: expect.stringContaining('pages/tree/index.vue'), line: 3,
      message: expect.stringContaining('<Wrap> 自身模板中的组件无法从插槽祖先读取注入键 "group"')
    })])
    const runtime = new Map<string, { exports: unknown }>()
    const page = await loadWeChatRegistration(output, 'pages/tree/index', 'Page', runtime)
    const wrap = await loadWeChatRegistration(output, 'components/Wrap', 'Component', runtime)
    const group = await loadWeChatRegistration(output, 'components/Group', 'Component', runtime)
    const leaf = await loadWeChatRegistration(output, 'components/Leaf', 'Component', runtime)
    const pageInstance = createWeChatInstance(page.options)
    const packet = readInjectionPacket(page.wxml, pageInstance.data)
    const wrapper = createWeChatInstance(wrap.options, { fmpInject: packet })
    const privateLeaf = createWeChatInstance(leaf.options, { fmpInject: readInjectionPacket(wrap.wxml, wrapper.data) })
    const slottedLeaf = createWeChatInstance(leaf.options, { fmpInject: packet })
    const owner = createWeChatInstance(group.options)
    for (const instance of [owner, wrapper, privateLeaf, slottedLeaf]) runWeChatLifecycle(instance, 'attached')
    linkWeChatRelations(slottedLeaf, [owner])
    expect(privateLeaf.data).toMatchObject({ group: 'fallback', other: 'from page' })
    expect(slottedLeaf.data).toMatchObject({ group: 'from group', other: 'from page' })
  })

  it('合并 watcher 刷新，浅比较集合 getter 并报告递归上限', async () => {
    const { result, output } = await createTempProject({
      'pages/batch/index.vue': `<template><button id="two" @click="two" /></template>
<script setup>
import { ref, watch, onMounted } from 'vue'
const n = ref(1)
const m = ref(2)
const other = ref(0)
const loop = ref(0)
const log = ref([])
const sync = ref([])
function record(s) { log.value = [...log.value, s] }
function two() { n.value++; n.value++ }
watch(() => [n.value, m.value], (next, prev) => record(prev[0] + '->' + next[0]))
watch(() => ({ n: n.value }), next => record('obj:' + next.n), { flush: 'post' })
watch(n, next => { sync.value = [...sync.value, next] }, { flush: 'sync' })
const stopLoop = watch(loop, value => { if (value < 100) loop.value++ })
onMounted(() => { watch(m, () => record('nested')) })
const postLoop = ref(0)
watch(postLoop, value => { if (value < 100) postLoop.value++ }, { flush: 'post' })
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: expect.stringContaining('pages/batch/index.vue'), line: 16, message: expect.stringContaining('嵌套 watcher')
    }))
    const { options, js, wxml } = await loadWeChatRegistration(output, 'pages/batch/index', 'Page')
    expect(js).not.toContain('watch(m')
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    runWeChatLifecycle(instance, 'onReady')
    instance.other.value++
    await Promise.resolve()
    expect(instance.data.log).toEqual([])
    dispatchWeChatEvent(instance, wxml, '#two', 'tap')
    expect(instance.data.sync).toEqual([2, 3])
    expect(instance.data.log).toEqual([])
    await Promise.resolve()
    expect(instance.data.log).toEqual(['1->3'])
    await flushWeChatWatchers()
    expect(instance.data.log).toEqual(['1->3', 'obj:3'])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      instance.loop.value++
      await Promise.resolve()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('16'))
      expect(instance.data.loop).toBe(17)
      instance.stopLoop()
      warn.mockClear()
      instance.postLoop.value++
      await flushWeChatWatchers()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('16'))
      expect(instance.data.postLoop).toBe(17)
    } finally {
      warn.mockRestore()
    }
  })

  it('保留方法体语法、普通回调的 this 与同名局部绑定', async () => {
    const { result, output } = await createTempProject({
      'pages/syntax/index.vue': `<template><button id="go" @click="go" /></template>
<script setup lang="ts">
import { ref } from 'vue'
const n = ref(0)
const list = ref([1])
function go() {
  const { length: len } = list.value
  n.value = list.value?.length ?? 0
  list.value = [...list.value, /a+/.test('aa') ? 2 : 3]
  for (const v of list.value) n.value += v
  try { (() => { throw Error('test') })?.() } catch { n.value += len }
  list.value.forEach(function(v: number) { n.value += v })
  const local = function(n: { value: number }) { return n.value }
  n.value += local({ value: 10 })
}
</script>`
    })
    expect(result.errors).toEqual([])
    const { options, js, wxml } = await loadWeChatRegistration(output, 'pages/syntax/index', 'Page')
    expect(js).not.toContain('[OptionalMemberExpression]')
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    dispatchWeChatEvent(instance, wxml, '#go', 'tap')
    expect(instance.data.n).toBe(18)
    expect(instance.data.list).toEqual([1, 2])
  })

  it('无法转成 JS 的方法节点会报告 SFC 文件和行号', async () => {
    const { result } = await createTempProject({
      'pages/unsupported/index.vue': `<template><view /></template>
<script setup lang="ts">
function unsupported() {
  enum State { Init }
  return State.Init
}
</script>`
    })
    expect(result.errors.map(error => error.message).join('\n')).toMatch(/pages\/unsupported\/index\.vue:4: .*TSEnumDeclaration/)
  })

  it('手动触发浅 ref，区分深浅只读写入和原始对象', async () => {
    const { result, output } = await createTempProject({
      'pages/shallow/index.vue': `<template><button id="go" @click="go" /></template>
<script setup>
import { ref, shallowRef, triggerRef, readonly, shallowReadonly, markRaw, toRaw, isRef, watch, watchEffect } from 'vue'
const box = shallowRef({ count: 0 })
const deep = readonly(box)
const raw = markRaw({ value: 1 })
const tree = ref({ raw, nested: { value: 1 } })
const shallow = shallowReadonly(tree)
const log = ref('')
const seen = ref(0)
watch(box, value => { log.value += value.count }, { flush: 'sync' })
watchEffect(() => { seen.value = box.value.count }, { flush: 'sync' })
function go() {
  deep.value.count++
  shallow.value = { nested: { value: 99 } }
  shallow.value.nested.value++
  tree.value.raw.value++
  box.value.count++
  triggerRef(box)
  triggerRef(box)
  log.value += ':' + String(isRef(toRaw(box))) + ':' + String(toRaw(tree.value).raw === raw)
}
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.objectContaining({ line: 14, message: expect.stringContaining('readonly') }),
      expect.objectContaining({ line: 15, message: expect.stringContaining('shallowReadonly') })
    ])
    const { options, wxml } = await loadWeChatRegistration(output, 'pages/shallow/index', 'Page')
    const instance = createWeChatInstance(options)
    const nativeSetData = instance.setData
    runWeChatLifecycle(instance, 'onLoad')
    await flushWeChatWatchers()
    nativeSetData.mockClear()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      dispatchWeChatEvent(instance, wxml, '#go', 'tap')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('只读属性'))
      expect(instance.data).toMatchObject({ box: { count: 1 }, log: '11:true:true', seen: 1 })
      expect(instance.tree.value.nested.value).toBe(2)
      expect(instance.tree.value.raw.value).toBe(2)
      expect(instance.data.tree.raw.value).toBe(1)
      expect(nativeSetData).not.toHaveBeenCalled()
      await flushWeChatWatchers()
      expect(nativeSetData).toHaveBeenCalledTimes(1)
      expect(nativeSetData.mock.calls[0]?.[0]).toMatchObject({ box: { count: 1 }, 'tree.nested.value': 2 })
    } finally {
      warn.mockRestore()
    }
  })

  it('将跨文件和同文件 composable 中的 watcher 提升到各自实例的原生生命周期', async () => {
    const { result, output } = await createTempProject({
      'composables/useCounter.ts': `import { ref as state, watch as observe, watchEffect as effect, onWatcherCleanup as cleanup } from 'vue'
export function useCounter(seed) {
  const n = state(seed)
  const log = state('')
  const effectValue = state(-1)
  const phases = state('')
  const increment = () => { n.value++ }
  observe(n, (next, old) => {
    log.value += old + '>' + next
    cleanup(() => { log.value += '!' })
  })
  effect(() => { effectValue.value = n.value * 2 })
  observe(n, () => { phases.value += 'sync;' }, { flush: 'sync' })
  observe(n, () => { phases.value += 'post;' }, { flush: 'post' })
  return { n, log, effectValue, increment, phases }
}`,
      'pages/watches/index.vue': `<template><button id="inc" @click="increment" /><button id="local" @click="localIncrement" /><button id="stop" @click="stop" /></template>
<script setup>
import { ref, watch } from 'vue'
import { useCounter } from '../../composables/useCounter'
const { n, log, effectValue, increment, phases } = useCounter(2)
const { n: other, effectValue: otherEffect } = useCounter(5)
function useLocal() {
  const value = ref(0)
  const output = ref(0)
  const localIncrement = () => { value.value++ }
  const stop = watch(() => value.value, next => { output.value = next + 7 })
  return { output, localIncrement, stop }
}
const { output, localIncrement, stop } = useLocal()
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const { options, wxml } = await loadWeChatRegistration(output, 'pages/watches/index', 'Page')
    const renderedPhases: unknown[] = []
    const instance = createWeChatInstance(options, {}, () => { renderedPhases.push(instance.data.phases) })
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data).toMatchObject({ n: 2, log: '', effectValue: 4, other: 5, otherEffect: 10, output: 0 })
    await flushWeChatWatchers()
    renderedPhases.length = 0
    dispatchWeChatEvent(instance, wxml, '#inc', 'tap')
    dispatchWeChatEvent(instance, wxml, '#local', 'tap')
    expect(instance.data).toMatchObject({ phases: 'sync;', log: '' })
    await flushWeChatWatchers()
    expect(instance.data).toMatchObject({ n: 3, log: '2>3', effectValue: 6, other: 5, otherEffect: 10, output: 8 })
    expect(renderedPhases).toEqual(['sync;', 'sync;post;'])
    dispatchWeChatEvent(instance, wxml, '#stop', 'tap')
    dispatchWeChatEvent(instance, wxml, '#local', 'tap')
    await flushWeChatWatchers()
    expect(instance.data.output).toBe(8)
    runWeChatLifecycle(instance, 'onUnload')
    expect(instance.data.log).toBe('2>3!')
  })

  it('通过选择性原生透传注入函数和 Symbol，未提供时只执行一次工厂', async () => {
    const { result, output } = await createTempProject({
      'keys.ts': `export const ACTION = Symbol('action')
export const OTHER = Symbol('action')`,
      'pages/providers/index.vue': `<template><Bridge /><Clean /></template>
<script setup>
import { ref, provide } from 'vue'
import Bridge from '../../components/Bridge.vue'
import Clean from '../../components/Clean.vue'
import { ACTION as key } from '../../keys'
const count = ref(0)
function report(value) { count.value += value; return count.value }
provide(key, report)
provide('inline', value => value * 2)
provide('value', false)
</script>`,
      'components/Bridge.vue': `<template><Consumer /><Clean /></template>
<script setup>
import Consumer from './Consumer.vue'
import Clean from './Clean.vue'
</script>`,
      'components/Clean.vue': '<template><view /></template>',
      'components/Consumer.vue': `<template><button id="run" @click="run">{{ label }}</button></template>
<script setup>
import { inject, ref } from 'vue'
import { ACTION, OTHER } from '../keys.ts'
const runAction = inject(ACTION, () => -1)
const double = inject('inline', () => -2)
const distinct = inject(OTHER, 'different')
const calls = ref(0)
const flag = inject('value', () => { calls.value++; return 123 }, true)
const fallback = inject('absent', () => { calls.value++; return { tag: 'default' } }, true)
const label = ref('')
function run() {
  label.value = [runAction(3), double(4), distinct, flag, fallback.tag, fallback === fallback].join(':')
}
</script>`
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const modules = new Map<string, { exports: unknown }>()
    const [page, bridge, leaf, clean] = await Promise.all([
      loadWeChatRegistration(output, 'pages/providers/index', 'Page', modules),
      loadWeChatRegistration(output, 'components/Bridge', 'Component', modules),
      loadWeChatRegistration(output, 'components/Consumer', 'Component', modules),
      loadWeChatRegistration(output, 'components/Clean', 'Component', modules)
    ])
    expect(page.wxml).not.toMatch(/<clean[^>]*fmp-inject/)
    expect(bridge.wxml).not.toMatch(/<clean[^>]*fmp-inject/)
    expect(clean.options.properties?.fmpInject).toBeUndefined()
    expect(bridge.options.properties.fmpInject).toBeDefined()
    const wxs = page.wxml.match(/<wxs module="fmpInjection">([^]*?)<\/wxs>/)?.[1]
    expectWxsSyntax(wxs!)
    const host = createWeChatInstance(page.options)
    runWeChatLifecycle(host, 'onLoad')
    const middle = createWeChatInstance(bridge.options, { fmpInject: readInjectionPacket(page.wxml, host.data) })
    const withProvider = createWeChatInstance(leaf.options, { fmpInject: readInjectionPacket(bridge.wxml, middle.data) })
    const withoutProvider = createWeChatInstance(leaf.options)
    for (const instance of [withProvider, withoutProvider]) {
      runWeChatLifecycle(instance, 'attached')
      dispatchWeChatEvent(instance, leaf.wxml, '#run', 'tap')
      dispatchWeChatEvent(instance, leaf.wxml, '#run', 'tap')
    }
    expect(host.data.count).toBe(6)
    expect(withProvider.data).toMatchObject({ label: '6:8:different:false:default:true', calls: 1 })
    expect(withoutProvider.data).toMatchObject({ label: '-1:-2:different:123:default:true', calls: 2 })
    expect(withProvider.data.runAction).toBeNull()
    runWeChatLifecycle(host, 'onUnload')
  })

  it('对不支持的 Composition API 输出显式 warning 而不污染原生 data', async () => {
    const { result, output } = await createTempProject({
      'pages/unsupported/index.vue': `
        <template>
          <view>{{ ok }}</view>
        </template>
        <script setup lang="ts">
        import {
          ref,
          getCurrentInstance,
          useSlots,
          useAttrs,
          onErrorCaptured,
          inject
        } from 'vue'

        const ok = ref('yes')
        const inst = getCurrentInstance()
        const slots = useSlots()
        const attrs = useAttrs()
        const pageInjected = inject('theme', 'light')
        onErrorCaptured(() => false)
        </script>
      `
    })

    expect(result.errors).toEqual([])
    const warningMessages = result.warnings.map(w => w.message)
    expect(warningMessages.some(m => m.includes('getCurrentInstance'))).toBe(true)
    expect(warningMessages.some(m => m.includes('useSlots'))).toBe(true)
    expect(warningMessages.some(m => m.includes('useAttrs'))).toBe(true)
    expect(warningMessages.some(m => m.includes('onErrorCaptured'))).toBe(true)
    for (const warning of result.warnings.filter(w => /Composition API 降级|provide\/inject 降级/.test(w.message))) {
      expect(warning.file).toContain('pages/unsupported/index.vue')
      expect(warning.line).toBeGreaterThan(0)
    }

    const { options } = await loadWeChatRegistration(output, 'pages/unsupported/index', 'Page')
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.data).toEqual({ ok: 'yes', pageInjected: 'light' })
  })
})
