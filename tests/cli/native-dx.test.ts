import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { realpathSync } from 'node:fs'
import { access, cp, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { checkAndRemoveCliProject } from '../helpers/cli-output.js'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { parse } from 'node-html-parser'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle, setWeChatProperties } from '../helpers/native-wechat.js'

const cli = resolve('dist/cli/index.js')
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'fuckmp-native-dx-')) })
afterEach(() => checkAndRemoveCliProject(root, ['dist', 'configured-dist', 'dev-dist']))

async function writeSources(files: Record<string, string>) {
  for (const [name, contents] of Object.entries(files)) {
    const path = join(root, 'src', name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents)
  }
}

function build(cwd = root, args: string[] = []) {
  return spawnSync(process.execPath, [cli, 'build', '--app-id', 'touristappid', ...args], {
    cwd, encoding: 'utf8', timeout: 10_000
  })
}

it('reports the existing setup dependency file from both the project and its parent', async () => {
  await writeSources({
    'app.json': '{"pages":["pages/i"]}',
    'pages/i.vue': `<template><view>{{ a }}</view></template>
<script setup>
import { ref } from 'vue'
import { make } from '../utils/usesVue'
const a = ref(make().value)
</script>`,
    'utils/usesVue.ts': `import { ref } from 'vue'
export const make = () => ref(1)`
  })
  const parent = dirname(root)
  for (const result of [
    build(),
    build(parent, ['-i', relative(parent, join(root, 'src')), '-o', relative(parent, join(root, 'dist'))])
  ]) {
    const log = result.stdout + result.stderr
    expect(result.status, log).toBe(1)
    expect(log).toMatch(/pages[/\\]i\.vue:4:.*工具模块不能依赖 Vue/)
    const origin = log.match(/\(([^()\n]*usesVue\.ts):1\)/)?.[1]
    // Node 子进程会把 macOS 的 /var 收成 /private/var，这里比的是同一个文件。
    expect(realpathSync(origin!)).toBe(realpathSync(join(root, 'src/utils/usesVue.ts')))
    await expect(access(origin!)).resolves.toBeUndefined()
  }
})

it('emits identical dist files when the source root moves', async () => {
  await writeSources({
    'app.vue': `<script setup>import { provide } from 'vue'; provide('amount', 1)</script>`,
    'pages/index.vue': `<template><view class="example" @tap.self="hit">{{ amount }} {{ label }}</view></template>
<script setup>
import { inject } from 'vue'
import { label } from '../label'
const amount = inject('amount')
function hit() { amount.value++ }
</script>
<style scoped>.example { color: red; }</style>`,
    'label.ts': 'export const label = "ready"'
  })
  const other = join(root, 'relocated')
  await cp(join(root, 'src'), join(other, 'src'), { recursive: true })
  const dist = join(root, 'dist')
  const moved = join(other, 'dist')
  try {
    for (const cwd of [root, other]) {
      const result = build(cwd)
      expect(result.status, result.stdout + result.stderr).toBe(0)
    }
    const files = async (output: string) => (await readdir(output, { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isFile()).map(entry => relative(output, join(entry.parentPath, entry.name))).sort()
    const original = await files(dist)
    const wxml = await readFile(join(dist, 'pages/index.wxml'), 'utf8')
    const scope = wxml.match(/\bfmp-scope-[a-z0-9]+\b/)?.[0]
    expect(scope).toBeDefined()
    expect(await readFile(join(dist, 'pages/index.wxss'), 'utf8')).toContain(`.example.${scope}`)
    expect(await files(moved)).toEqual(original)
    for (const name of original) {
      const bytes = await readFile(join(dist, name))
      expect(bytes.includes(root), name).toBe(false)
      expect((await readFile(join(moved, name))).equals(bytes), name).toBe(true)
    }
  } finally {
    await checkAndRemoveCliProject(other, ['dist'])
  }
})

it('maps static app globalProperties to template data and setup reads', async () => {
  await writeSources({
    'app.vue': `<script setup>
import { createApp } from 'vue'
const app = createApp({})
app.config.globalProperties.$label = 'phase18'
app.config.globalProperties['$settings'] = { offset: 3 }
</script>`,
    'pages/index.vue': `<template><view>{{ $label }} / {{ $settings.offset }} / {{ offset }}</view></template>
<script setup>
import { getCurrentInstance } from 'vue'
const instance = getCurrentInstance()
const offset = instance.appContext.config.globalProperties.$settings.offset + 1
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options, wxml } = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
  const page = createWeChatInstance(options)
  runWeChatLifecycle(page, 'onLoad')
  const reads = [...wxml.matchAll(/\{\{\s*(\w+)(?:\.offset)?\s*\}\}/g)].map(match => page.data[match[1]!])
  expect(reads).toEqual(['phase18', { offset: 3 }, 4])
})

it('rejects dynamic app globalProperties at the assignment line', async () => {
  await writeSources({
    'app.vue': `<script setup>
import { createApp } from 'vue'
const app = createApp({})
app.config.globalProperties.$label = () => 1
</script>`,
    'pages/index.vue': '<template><view /></template>'
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/app\.vue:4:.*globalProperties.*静态数据/)
})

it.each(['build', 'dev'])('%s registers static defineAsyncComponent as a native local component', async command => {
  await writeSources({
    'pages/index.vue': `<template><Card label="async" /></template>
<script setup>
import { defineAsyncComponent as defineAsync } from 'vue'
const Card = defineAsync(() => import('./Card.vue'))
</script>`,
    'pages/Card.vue': '<template><view>{{ label }}</view></template><script setup>defineProps({ label: String })</script>'
  })
  const dist = join(root, 'dist')
  const check = async () => {
    expect(JSON.parse(await readFile(join(dist, 'pages/index.json'), 'utf8')).usingComponents.card).toBe('./Card')
    expect(JSON.parse(await readFile(join(dist, 'pages/Card.json'), 'utf8')).component).toBe(true)
    expect(JSON.parse(await readFile(join(dist, 'app.json'), 'utf8')).pages).toEqual(['pages/index'])
    expect(await readFile(join(dist, 'pages/index.wxml'), 'utf8')).toContain('<card label="async"')
  }
  if (command === 'build') {
    const result = build()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    await check()
    return
  }
  const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
  const closed = once(dev, 'close')
  try {
    await vi.waitFor(check, { timeout: 5000 })
  } finally {
    dev.kill()
    await closed
  }
})

it('fails at the source line for defineAsyncComponent with runtime loader options', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card /></template>
<script setup>
import * as Vue from 'vue'
const Card = Vue.defineAsyncComponent({ loader: () => import('./Card.vue'), delay: 50 })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:4:.*原生 defineAsyncComponent 仅能静态注册/)
})

it('rejects a loadingComponent that needs an unloaded package at the loader line', async () => {
  await writeSources({
    'app.json': JSON.stringify({ subpackages: [{ root: 'other', pages: ['pages/index'] }] }),
    'pages/index.vue': `<template><Card /></template>
<script setup>
import { defineAsyncComponent } from 'vue'
import Loading from '../other/components/Loading.vue'
const Card = defineAsyncComponent({ loader: () => import('../other/components/Card.vue'), loadingComponent: Loading })
</script>`,
    'other/pages/index.vue': '<template><view /></template>',
    'other/components/Loading.vue': '<template><view>Loading</view></template>',
    'other/components/Card.vue': '<template><view>Card</view></template>'
  })
  const result = build()
  expect(result.status).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:5:.*loadingComponent 必须是主包或调用方所在包内/)
})

it.each([
  ['missing', 'components/Missing.vue', 'pages/index.vue:3', /必须是项目内的原生 \.vue 组件/],
  ['subpackage caller', 'sub/components/Loading.vue', 'sub/pages/index.vue:3', /必须是主包内的原生组件/],
  ['inferred subpackage', 'inferred/components/Loading.vue', 'pages/index.vue:3', /必须是主包内的原生组件/],
  ['self reference', 'components/Loading.vue', 'components/Loading.vue:3', /不能作为自身的占位组件/]
] as const)('diagnoses invalid crossPackagePlaceholder at the reference line: %s', async (kind, placeholder, location, reason) => {
  const reference = (card: string) => `<template><Card /></template>
<script setup>
import Card from '${card}'
</script>`
  const loading = '<template><view>Loading</view></template>'
  await writeSources({
    'app.json': JSON.stringify({ subpackages: [{ root: 'sub', pages: ['pages/index'] }, { root: 'other', pages: ['pages/index'] }] }),
    'vue3mp.config.json': JSON.stringify({ crossPackagePlaceholder: placeholder }),
    'pages/index.vue': kind === 'subpackage caller' ? '<template><view /></template>' :
      reference(kind === 'self reference' ? '../components/Loading.vue' : '../other/components/Card.vue'),
    'sub/pages/index.vue': kind === 'subpackage caller' ? reference('../../other/components/Card.vue') : '<template><view /></template>',
    'sub/components/Loading.vue': loading,
    'inferred/pages/index.vue': '<template><view /></template>',
    'inferred/components/Loading.vue': loading,
    'components/Loading.vue': kind === 'self reference' ? reference('../other/components/Card.vue') : loading,
    'other/pages/index.vue': '<template><view /></template>',
    'other/components/Card.vue': '<template><view>Card</view></template>'
  })
  const result = build()
  const log = result.stdout + result.stderr
  expect(result.status, log).toBe(1)
  const diagnostic = log.split('\n').find(line => line.includes(location + ':') && line.includes('crossPackagePlaceholder'))
  expect(diagnostic).toMatch(reason)
  expect(diagnostic).not.toContain('loadingComponent')
})

it.each([
  [false, true, undefined], [true, true, undefined], [true, false, undefined],
  [true, true, 'explicit'], [true, false, 'configured']
] as const)('generates native component placeholders and resolves late refs (declared: %s, async: %s, loading: %s)', async (declared, asyncLoader, loading) => {
  const page = (source: string, templateRef = true) => `<template><AsyncCard ref="card" /></template>
<script setup>
import { computed, ref, useTemplateRef, watch } from 'vue'
const card = ${templateRef ? "useTemplateRef('card')" : 'ref(null)'}
${asyncLoader && loading === 'explicit' && source !== '../components/Card.vue' ? `import { defineAsyncComponent } from 'vue'
import Loading from '${source.replace(/other\/components\/Card.vue$/, 'components/Loading.vue')}'
const AsyncCard = defineAsyncComponent({ loader: () => import('${source}'), loadingComponent: Loading })` : asyncLoader ? `import { defineAsyncComponent } from 'vue'
const AsyncCard = defineAsyncComponent(() => import('${source}'))` : `import AsyncCard from '${source}'`}
function read() { return card.value?.message ?? 'not ready' }
const status = computed(() => card.value?.message ?? 'not ready')
function computedStatus() { return status.value }
const count = ref(0)
const change = ref('')
watch(card, (next, prev) => {
  count.value++
  change.value = (prev?.message ?? 'none') + '→' + (next?.message ?? 'none')
}, { flush: '${templateRef ? 'sync' : 'post'}' })
</script>`
  const packages = { subpackages: [{ root: 'sub', pages: ['pages/index'] }, { root: 'other', pages: ['pages/index'] }] }
  await writeSources({
    ...(declared && { 'app.json': JSON.stringify(packages) }),
    ...(loading === 'configured' && { 'vue3mp.config.json': JSON.stringify({ crossPackagePlaceholder: 'components/Loading.vue' }) }),
    'pages/index.vue': page('../other/components/Card.vue'),
    'sub/pages/index.vue': page('../../other/components/Card.vue', false),
    'other/pages/index.vue': page('../components/Card.vue'),
    'other/components/Card.vue': '<template><view>Async card</view></template>',
    'components/Loading.vue': '<template><view>Loading card text</view></template>'
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  for (const [file, target] of [['pages/index', '../other/components/Card'],
    ['sub/pages/index', '../../other/components/Card']]) {
    const json = JSON.parse(await readFile(join(output, file + '.json'), 'utf8'))
    expect(json.usingComponents['async-card']).toBe(target)
    expect(json.componentPlaceholder).toEqual({ 'async-card': loading ? 'fmp-package-placeholder-async-card' : 'view' })
    if (loading) expect(json.usingComponents['fmp-package-placeholder-async-card']).toBe(target.replace('other/components/Card', 'components/Loading'))
    const { options, wxml } = await loadWeChatRegistration(output, file, 'Page')
    const instance = createWeChatInstance(options)
    const marker = wxml.match(/class="(fmp-template-ref-\d+)"/)?.[1]
    expect(marker).toBeDefined()
    let selected: { message: string } | undefined = loading ? { message: 'loading' } : undefined
    const select = vi.fn(selector => selector === '.' + marker ? selected : undefined)
    Object.assign(instance, { selectComponent: select })
    runWeChatLifecycle(instance, 'onLoad')
    expect(instance.read()).toBe('not ready')
    await runWeChatLifecycle(instance, 'onReady')
    expect(instance.read()).toBe('not ready')
    expect(instance.computedStatus()).toBe('not ready')
    expect(instance.data.count).toBe(0)
    const { options: targetOptions } = await loadWeChatRegistration(output, 'other/components/Card', 'Component')
    const handler = wxml.match(/bind:fmprefready="([^"]+)"/)?.[1]
    expect(handler).toBeDefined()
    const event = { currentTarget: { dataset: { fmpRefMarker: marker } } }
    const targetInstance = createWeChatInstance(targetOptions)
    const trigger = vi.fn(() => instance[handler!](event))
    Object.assign(targetInstance, { is: 'components/Loading', dataset: { fmpRefRoute: 'other/components/Card' }, triggerEvent: trigger })
    runWeChatLifecycle(targetInstance, 'attached')
    runWeChatLifecycle(targetInstance, 'ready')
    expect(trigger).not.toHaveBeenCalled()
    selected = { message: 'loaded' }
    Object.assign(targetInstance, { is: 'other/components/Card' })
    runWeChatLifecycle(targetInstance, 'ready')
    await flushWeChatWatchers()
    expect(instance.read()).toBe('loaded')
    expect(instance.computedStatus()).toBe('loaded')
    expect(instance.data.count).toBe(1)
    expect(instance.data.change).toBe('none→loaded')
    expect(select).toHaveBeenLastCalledWith('.' + marker)
    runWeChatLifecycle(instance, 'onUnload')
    expect(instance.read()).toBe('not ready')
  }
  expect(JSON.parse(await readFile(join(output, 'other/pages/index.json'), 'utf8')).componentPlaceholder).toBeUndefined()
  expect(JSON.parse(await readFile(join(output, 'other/components/Card.json'), 'utf8')).component).toBe(true)
})

it.each(['explicit', 'configured'] as const)('rejects recursive %s loading at the component reference line', async mode => {
  await writeSources({
    'app.json': JSON.stringify({ subpackages: [{ root: 'other', pages: ['pages/index'] }] }),
    ...(mode === 'configured' && { 'vue3mp.config.json': JSON.stringify({ crossPackagePlaceholder: 'components/Loading.vue' }) }),
    'pages/index.vue': '<template><Loading /></template><script setup>import Loading from "../components/Loading.vue"</script>',
    'components/Loading.vue': mode === 'explicit' ? `<template><Card /></template>
<script setup>
import { defineAsyncComponent } from 'vue'
import Loading from './Loading.vue'
const Card = defineAsyncComponent({ loader: () => import('../other/components/Card.vue'), loadingComponent: Loading })
</script>` : '<template><Inner /></template><script setup>import Inner from "./Inner.vue"</script>',
    'components/Inner.vue': `<template><Card /></template>
<script setup>
import Card from '../other/components/Card.vue'
</script>`,
    'other/pages/index.vue': '<template><view /></template>',
    'other/components/Card.vue': '<template><view /></template>'
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(mode === 'explicit' ?
    /components\/Loading\.vue:5:.*loadingComponent 不能指向调用方组件自身/ :
    /components\/Inner\.vue:3:.*crossPackagePlaceholder 不能间接引用自身/)
})

it.each([
  ['const props = defineProps(["amount"])\nconst x = { ...toRefs(props) }', /index\.vue:5:.*toRefs\(\) 不支持展开.*直接读取 props\.key/],
  ['const state = reactive({ key: 1 })\nconst x = { ...toRefs(state) }', /index\.vue:5:.*toRefs\(\) 不支持展开.*const \{ key \} = toRefs\(state\)/],
  ['const { amount, ...x } = defineProps(["amount", "extra"])', /index\.vue:4:.*defineProps\(\) 解构暂不支持 rest/]
] as const)('diagnoses unsupported props expansion at its source line', async (script, diagnostic) => {
  await writeSources({
    'pages/index.vue': '<template><Card /></template><script setup>import Card from "../components/index.vue"</script>',
    'components/index.vue': `<template><view /></template>
<script setup>
import { reactive, toRefs } from 'vue'
${script}
function read() { return x }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(diagnostic)
})

it('suggests template bindings instead of spreading toRefs in a setup return', async () => {
  await writeSources({
    'pages/index.vue': '<template><Card /></template><script setup>import Card from "../components/index.vue"</script>',
    'components/index.vue': `<template><view>{{ key }}</view></template>
<script>
import { defineComponent, reactive, toRefs } from 'vue'
export default defineComponent({
  setup() {
    const state = reactive({ key: 1 })
    return { ...toRefs(state) }
  }
})
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/components\/index\.vue:7:.*toRefs\(\) 不支持展开.*<script setup> 顶层.*模板直接使用/)
})

it('reports a static import into an independent subpackage at the import line', async () => {
  await writeSources({
    'app.json': JSON.stringify({ pages: ['pages/index'], subpackages: [{ root: 'other', independent: true, pages: ['pages/index'] }] }),
    'pages/index.vue': `<template><Card /></template>
<script setup>
import Card from '../other/components/Card.vue'
</script>`,
    'other/pages/index.vue': '<template><view /></template>',
    'other/components/Card.vue': '<template><view /></template>'
  })
  const result = build()
  expect(result.status).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:3:.*静态组件导入.*独立分包/)
})

it.each(['independent', 'missing'])('rejects an unmappable %s async component at the loader source line', async mode => {
  await writeSources({
    'app.json': JSON.stringify({ subpackages: [{ root: 'other', independent: true, pages: ['pages/index'] }] }),
    'pages/index.vue': `<template><Card /></template>
<script setup>
import { defineAsyncComponent } from 'vue'
const Card =
  defineAsyncComponent(() => import('../other/components/Card.vue'))
</script>`,
    'other/pages/index.vue': '<template><view /></template>',
    ...(mode === 'independent' && { 'other/components/Card.vue': '<template><view /></template>' })
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:5:.*defineAsyncComponent 无法注册/)
})

it('reads and writes an exposed ref as a plain value through a parent template ref', async () => {
  await writeSources({
    'pages/index.vue': `<template><Child ref="child" /></template>
<script setup>
import { onMounted, ref, useTemplateRef } from 'vue'
import Child from '../components/Child.vue'
const child = useTemplateRef('child')
const seen = ref('')
onMounted(() => {
  seen.value = String(child.value.total)
  child.value.total++
  child.value.bump()
  seen.value += ':' + child.value.total
})
</script>`,
    'components/Child.vue': `<template><view>{{ count }}</view></template>
<script setup>
import { ref } from 'vue'
const count = ref(4)
function bump() { count.value++ }
defineExpose({ total: count, bump })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const child = await loadWeChatRegistration(output, 'components/Child', 'Component')
  const instance = createWeChatInstance(child.options)
  runWeChatLifecycle(instance, 'attached')
  expect(child.options.behaviors).toContain('wx://component-export')
  const exposed = child.options.export.call(instance)
  expect(Object.keys(exposed)).toEqual(['total', 'bump'])
  const parent = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const page = createWeChatInstance(parent.options)
  Object.assign(page, { selectComponent: () => exposed })
  runWeChatLifecycle(page, 'onLoad')
  await runWeChatLifecycle(page, 'onReady')
  expect(page.data.seen).toBe('4:6')
  expect(instance.data.count).toBe(6)
})

it('rejects non-static defineExpose at its source line', async () => {
  await writeSources({
    'pages/index.vue': '<template><Child /></template><script setup>import Child from "../components/Child.vue"</script>',
    'components/Child.vue': `<template><view /></template>
<script setup>
const state = { n: 1 }
defineExpose(state)
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/components\/Child\.vue:4:.*原生 defineExpose 仅支持/)
})

it('exposes live toRefs fields and model refs, including a model with get/set transforms', async () => {
  await writeSources({
    'pages/index.vue': '<template><Child /></template><script setup>import Child from "../components/Child.vue"</script>',
    'components/Child.vue': `<template><view>{{ n }} {{ model }} {{ custom }}</view></template>
<script setup>
import { toRefs, reactive } from 'vue'
const state = reactive({ n: 1 })
const { n } = toRefs(state)
const [model] = defineModel({ default: 2 })
const custom = defineModel('custom', { default: 3, get: value => value + 1, set: value => value * 2 })
function step() { state.n++ }
defineExpose({ count: n, model, custom, step })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Child', 'Component')
  const instance = createWeChatInstance(options, { modelValue: 2, custom: 3 })
  instance.triggerEvent = vi.fn()
  runWeChatLifecycle(instance, 'attached')
  const exposed = options.export.call(instance)
  expect([exposed.count, exposed.model, exposed.custom]).toEqual([1, 2, 4])
  exposed.step()
  expect(exposed.count).toBe(2)
  exposed.count = 5
  expect(exposed.count).toBe(5)
  exposed.model = 6
  expect(exposed.model).toBe(6)
  expect(instance.triggerEvent).toHaveBeenCalledWith('update:modelValue', 6)
  exposed.custom = 7
  expect(exposed.custom).toBe(8)
  expect(instance.triggerEvent).toHaveBeenCalledWith('update:custom', 14)
})

it('warns without throwing when a parent writes exposed props and injection toRefs', async () => {
  await writeSources({
    'app.vue': `<script setup>import { provide } from 'vue'; provide('shared', { amount: 2 })</script>`,
    'pages/index.vue': `<template><Child ref="child" :n="1" /></template>
<script setup>
import { useTemplateRef } from 'vue'
import Child from '../components/Child.vue'
const child = useTemplateRef('child')
function update() { child.value.n++; child.value.amount++ }
</script>`,
    'components/Child.vue': `<template><view>{{ n }} {{ amount }}</view></template>
<script setup>
import { inject, toRefs } from 'vue'
const props = defineProps({ n: Number })
const shared = inject('shared')
const { n } = toRefs(props)
const { amount } = toRefs(shared)
defineExpose({ n, amount })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const runtime = new Map<string, { exports: unknown }>()
  let app: ReturnType<typeof createWeChatInstance>
  const registration = await loadWeChatRegistration(output, 'app', 'App', runtime, { getApp: () => app })
  app = createWeChatInstance(registration.options)
  runWeChatLifecycle(app, 'onLaunch')
  const { options } = await loadWeChatRegistration(output, 'components/Child', 'Component', runtime)
  const child = createWeChatInstance(options, { n: 1 })
  runWeChatLifecycle(child, 'attached')
  const exposed = options.export.call(child)
  const page = createWeChatInstance((await loadWeChatRegistration(output, 'pages/index', 'Page', runtime)).options)
  Object.assign(page, { selectComponent: () => exposed })
  runWeChatLifecycle(page, 'onLoad')
  await runWeChatLifecycle(page, 'onReady')
  expect([exposed.n, exposed.amount]).toEqual([1, 2])
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(() => page.update()).not.toThrow()
    expect([exposed.n, exposed.amount]).toEqual([1, 2])
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^components\/Child\.vue:.*父组件.*defineExpose.*只读属性 n；.*更新/))
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^components\/Child\.vue:.*父组件.*defineExpose.*只读属性 amount；.*更新/))
  } finally {
    warn.mockRestore()
  }
})

it.each([
  ['const props = defineProps({ a: String })', 'props'],
  ['const { a } = defineProps({ a: String })', 'a'],
  ['const injected = inject("value", 1)', 'injected']
])('rejects unavailable exposed bindings: %s', async (declaration, binding) => {
  await writeSources({
    'pages/index.vue': '<template><Child /></template><script setup>import Child from "../components/Child.vue"</script>',
    'components/Child.vue': `<template><view /></template>
<script setup>
import { inject, ref } from 'vue'
${declaration}
const count = ref(0)
defineExpose({ ${binding}, count })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(new RegExp(`components/Child\\.vue:6:.*defineExpose.*"${binding}"`))
})

it('warns and continues for defineExpose in App and declared pages', async () => {
  await writeSources({
    'app.json': JSON.stringify({ pages: ['home/index'] }),
    'app.vue': '<script setup>\nconst value = 1\ndefineExpose({ value })\n</script>',
    'home/index.vue': '<template><view>{{ value }}</view></template>\n<script setup>\nconst value = 1\ndefineExpose({ value })\n</script>'
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(result.stdout + result.stderr).toMatch(/app\.vue:3:.*defineExpose 降级/)
  expect(result.stdout + result.stderr).toMatch(/home\/index\.vue:4:.*defineExpose 降级/)
  for (const file of ['app', 'home/index']) {
    expect(await readFile(join(root, 'dist', file + '.js'), 'utf8')).not.toMatch(/wx:\/\/component-export|defineExpose\(/)
  }
})

it('runs .self only for direct native events, not taps bubbling from another element', async () => {
  await writeSources({
    'pages/index.vue': `<template><view id="outer" @tap.self="hit">
  <view id="inner" @tap.self="hit"><text>child</text></view>
</view></template>
<script setup>
import { ref } from 'vue'
const count = ref(0)
function hit() { count.value++ }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options, wxml } = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
  const page = createWeChatInstance(options)
  runWeChatLifecycle(page, 'onLoad')
  const tree = parse(wxml)
  const outer = tree.querySelector('#outer')!
  const inner = tree.querySelector('#inner')!
  const currentTarget = { dataset: { fmpSelf: outer.getAttribute('data-fmp-self') } }
  const target = { dataset: { fmpSelf: inner.getAttribute('data-fmp-self') } }
  expect(currentTarget.dataset.fmpSelf).toBeDefined()
  expect(target.dataset.fmpSelf).not.toBe(currentTarget.dataset.fmpSelf)
  const handler = page[outer.getAttribute('bind:tap')!]
  handler.call(page, { currentTarget, target })
  expect(page.data.count).toBe(0)
  handler.call(page, { currentTarget, target: { dataset: { ...currentTarget.dataset } } })
  expect(page.data.count).toBe(1)
})

it('does not treat a slotted element with .self as the component listener target', async () => {
  await writeSources({
    'pages/index.vue': `<template><Panel><view id="slot" @tap.self="hit">slot</view></Panel></template>
<script setup>
import Panel from '../components/Panel.vue'
function hit() {}
</script>`,
    'components/Panel.vue': `<template><view id="panel" @tap.self="hit"><slot /></view></template>
<script setup>
import { ref } from 'vue'
const count = ref(0)
function hit() { count.value++ }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const panel = await loadWeChatRegistration(output, 'components/Panel', 'Component')
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const panelNode = parse(panel.wxml).querySelector('#panel')!
  const slotNode = parse(page.wxml).querySelector('#slot')!
  const currentTarget = { dataset: { fmpSelf: panelNode.getAttribute('data-fmp-self') } }
  const target = { dataset: { fmpSelf: slotNode.getAttribute('data-fmp-self') } }
  expect(currentTarget.dataset.fmpSelf).toBeDefined()
  expect(target.dataset.fmpSelf).toBeDefined()
  expect(target.dataset.fmpSelf).not.toBe(currentTarget.dataset.fmpSelf)
  const instance = createWeChatInstance(panel.options)
  runWeChatLifecycle(instance, 'attached')
  instance[panelNode.getAttribute('bind:tap')!]({ currentTarget, target })
  expect(instance.data.count).toBe(0)
  instance[panelNode.getAttribute('bind:tap')!]({ currentTarget, target: currentTarget })
  expect(instance.data.count).toBe(1)
})

it('isolates nested slot .self instances and rejects retargeted plain slot taps', async () => {
  await writeSources({
    'pages/index.vue': `<template><Box><Box /><button id="plain">slot</button></Box></template>
<script setup>import Box from '../components/Box.vue'</script>`,
    'components/Box.vue': `<template><view @tap.self="hit"><slot /></view></template>
<script setup>
import { ref } from 'vue'
const count = ref(0)
function hit() { count.value++ }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const panel = await loadWeChatRegistration(output, 'components/Box', 'Component')
  const node = parse(panel.wxml).querySelector('view')!
  const slot = parse(panel.wxml).querySelector('slot')!
  const outer = createWeChatInstance(panel.options)
  const inner = createWeChatInstance(panel.options)
  const eventTarget = (instance: typeof outer) => ({
    dataset: { fmpSelf: node.getAttribute('data-fmp-self')!.replace('{{__fmpSelfInstance}}', instance.viewData.__fmpSelfInstance as string) }
  })
  runWeChatLifecycle(outer, 'attached')
  runWeChatLifecycle(inner, 'attached')
  const outerTarget = eventTarget(outer)
  const innerTarget = eventTarget(inner)
  expect(outerTarget.dataset.fmpSelf).not.toBe(innerTarget.dataset.fmpSelf)
  expect(node.getAttribute('mark:fmpSelf')).toBe(node.getAttribute('data-fmp-self'))
  const handler = node.getAttribute('bind:tap')!
  inner[handler]({ currentTarget: innerTarget, target: innerTarget, mark: innerTarget.dataset })
  outer[handler]({ currentTarget: outerTarget, target: innerTarget, mark: innerTarget.dataset })
  outer[handler]({ currentTarget: outerTarget, target: outerTarget, mark: innerTarget.dataset })
  expect([outer.data.count, inner.data.count]).toEqual([0, 1])
  outer[handler]({ currentTarget: outerTarget, target: outerTarget, mark: outerTarget.dataset })
  expect(slot.getAttribute('mark:fmpSelf')).toBe('slot')
  outer[handler]({ currentTarget: outerTarget, target: outerTarget, mark: { fmpSelf: slot.getAttribute('mark:fmpSelf') } })
  expect([outer.data.count, inner.data.count]).toEqual([1, 1])
})

it.each([
  ["defineModel<boolean>('checked')", 'checked', 'checked'],
  ["defineModel('checked', { type: Boolean })", 'checked', 'checked'],
  ['defineModel<boolean>()', 'model-value', 'modelValue'],
  ["defineModel<boolean>('checked', { default: false })", 'checked', 'checked'],
  ["defineModel<boolean | string>('checked')", 'checked', 'checked'],
  ["defineModel('checked', { type: [Boolean, String] })", 'checked', 'checked']
])('compiles shorthand Boolean model attributes: %s', async (model, attribute, property) => {
  await writeSources({
    'pages/index.vue': `<template><Child ${attribute} /><Child disabled /></template>
<script setup>import Child from '../components/Child.vue'</script>`,
    'components/Child.vue': `<template><view>{{ model }}</view></template>
<script setup lang="ts">
const model = ${model}
defineProps<{ disabled?: boolean }>()
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const child = await loadWeChatRegistration(output, 'components/Child', 'Component')
  expect(parse(page.wxml).querySelectorAll('child').map(node =>
    node.getAttribute(attribute) ?? node.getAttribute('disabled'))).toEqual(['{{true}}', '{{true}}'])
  expect(child.options.properties[property]).toEqual({ type: null, value: false })
})

it.each([
  ["defineModel<string | boolean>('checked')", false],
  ["defineModel('checked', { type: [String, Boolean] })", false],
  ["defineModel('checked', { default: false })", false]
])('preserves empty-string shorthand without Boolean casting: %s', async (declaration, expectedDefault) => {
  await writeSources({
    'pages/index.vue': `<template><Child checked /></template>
<script setup>import Child from '../components/Child.vue'</script>`,
    'components/Child.vue': `<template><view>{{ model }}</view></template>
<script setup lang="ts">const model = ${declaration}</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const out = join(root, 'dist')
  const page = await loadWeChatRegistration(out, 'pages/index', 'Page')
  const child = await loadWeChatRegistration(out, 'components/Child', 'Component')
  expect(parse(page.wxml).querySelector('child')?.getAttribute('checked')).toBe('')
  expect(child.options.properties.checked).toEqual({ type: null, value: expectedDefault })
})

it('runs static const watcher options, asserted sources, imported callbacks, setup effects and whole props', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'utils/watch.ts': 'export function relay(next: number, prev: number, onCleanup: Function) { if (next <= (prev ?? -1)) throw Error("bad values"); onCleanup(() => {}); globalThis.__fmpTestSeen.push([next, prev]); }',
    'components/Card.vue': `<template><view>{{ effect }} {{ propChange }}</view></template>
<script setup lang="ts">
import { reactive, ref, watch, watchEffect } from 'vue'
import { relay } from '../utils/watch'
const props = defineProps<{ amount: number }>()
const n = ref(1)
const effect = ref(0)
const propChange = ref('')
const spreadChange = ref('')
const state = reactive({ count: 0 })
const stateChange = ref('')
const opts = { immediate: true, flush: 'sync' } as const
watch(n as any, relay, opts)
watch(props, (next, prev) => { propChange.value = prev.amount + '→' + next.amount }, { flush: 'sync' })
watch(() => ({ ...props }), (next, prev) => { spreadChange.value = prev.amount + '→' + next.amount }, { flush: 'sync' })
watch(() => ({ ...state, amount: props.amount }), (next, prev) => {
  stateChange.value = prev.count + ':' + prev.amount + '→' + next.count + ':' + next.amount
}, { flush: 'sync' })
function show() { effect.value = n.value * 2 + props.amount }
watchEffect(() => show(), { flush: 'sync' })
function increment() { n.value++; state.count++ }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const card = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(card.options, { amount: 1 })
  const seen: unknown[] = []
  vi.stubGlobal('__fmpTestSeen', seen)
  try {
    runWeChatLifecycle(child, 'attached')
    expect(child.data.effect).toBe(3)
    child.increment()
    expect(child.data.effect).toBe(5)
    expect(child.data.stateChange).toBe('0:1→1:1')
    expect(seen).toEqual([[1, undefined], [2, 1]])
    setWeChatProperties(child, { amount: 4 })
    expect(child.data.effect).toBe(8)
    expect(child.data.propChange).toBe('1→4')
    expect(child.data.spreadChange).toBe('1→4')
    expect(child.data.stateChange).toBe('1:1→1:4')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('registers native prop observers for a component whose only watcher spreads props', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><view>{{ latest }}</view></template>
<script setup>
import { ref, watch } from 'vue'
const props = defineProps({ amount: Number })
const latest = ref('')
watch(() => ({ ...props }), (next, prev) => { latest.value = prev.amount + '→' + next.amount }, { flush: 'sync' })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  expect(options.observers.amount).toBeTypeOf('function')
  const child = createWeChatInstance(options, { amount: 1 })
  runWeChatLifecycle(child, 'attached')
  const callback = vi.spyOn(child.__watcherEntries[0], 'cb')
  setWeChatProperties(child, { amount: 2 })
  options.observers.amount.call(child, 2)
  await flushWeChatWatchers()
  expect(callback).toHaveBeenCalledTimes(1)
  expect(callback.mock.calls[0]![1]).toMatchObject({ amount: 1 })
  expect(child.data.latest).toBe('1→2')
})

it.each([false, true])('keeps the previous props getter result after repeated observers and writes (shared runtime: %s)', async shared => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><view>{{ scalar }} / {{ spread }} / {{ assigned }} / {{ values }} / {{ json }}</view></template>
<script setup>
import { ref, watch } from 'vue'
const props = defineProps({ amount: Number })
const scalar = ref('')
const spread = ref('')
const assigned = ref('')
const values = ref('')
const json = ref('')
watch(() => props.amount, (next, prev) => { scalar.value = prev + '→' + next }, { flush: 'sync' })
watch(() => ({ ...props }), (next, prev) => { spread.value = prev.amount + '→' + next.amount }, { flush: 'sync' })
watch(() => Object.assign({}, props), (next, prev) => { assigned.value = prev.amount + '→' + next.amount }, { flush: 'sync' })
watch(() => Object.values(props), (next, prev) => { values.value = prev[0] + '→' + next[0] }, { flush: 'sync' })
watch(() => JSON.stringify(props), (next, prev) => { json.value = prev + '→' + next }, { flush: 'sync' })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const modules = new Map()
  if (shared) await loadWeChatRegistration(output, 'pages/index', 'Page', modules)
  const { options } = await loadWeChatRegistration(output, 'components/Card', 'Component', modules)
  const child = createWeChatInstance(options, { amount: 1 })
  runWeChatLifecycle(child, 'attached')
  setWeChatProperties(child, { amount: 2 })
  setWeChatProperties(child, { amount: 2 })
  await flushWeChatWatchers()
  expect(child.data).toMatchObject({
    scalar: '1→2', spread: '1→2', assigned: '1→2', values: '1→2',
    json: '{"amount":1}→{"amount":2}'
  })
})

it('captures a props getter result before the next native observer and setData flush', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><view>{{ summary }}</view></template>
<script setup>
import { ref, watch } from 'vue'
const props = defineProps({ amount: Number })
const summary = ref('')
watch(() => Object.defineProperty({ ...props }, 'amount', {
  enumerable: true, get: () => props.amount
}), (next, prev) => { summary.value = prev.amount + '→' + next.amount }, { flush: 'sync' })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(options, { amount: 1 })
  const nativeSetData = child.setData
  let amount = 1
  Object.defineProperty(child.properties, 'amount', { enumerable: true, get: () => amount })
  child.setData = vi.fn((patch, callback) => {
    options.observers.amount.call(child, amount)
    return nativeSetData(patch, callback)
  })
  runWeChatLifecycle(child, 'attached')
  const entry = child.__watcherEntries[0]
  const callback = vi.spyOn(entry, 'cb')
  amount = 2
  child.data.amount = 2
  options.observers.amount.call(child, amount)
  await flushWeChatWatchers()
  expect(callback).toHaveBeenCalledTimes(1)
  const [nextValue, oldValue] = callback.mock.calls[0]!
  expect(nextValue).toMatchObject({ amount: 2 })
  expect(oldValue).toMatchObject({ amount: 1 })
  expect(child.viewData.summary).toBe('1→2')
})

it('notifies shallow reference getters when an equal-content object is replaced', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card :cfg="{ k: 1 }" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><view>{{ objCalls }} / {{ cfgCalls }} / {{ itemCalls }}</view></template>
<script setup>
import { ref, watch } from 'vue'
const props = defineProps({ cfg: Object })
const obj = ref({ a: 1 })
const list = ref([{ a: 1 }, { a: 1 }])
const index = ref(0)
const objCalls = ref(0)
const cfgCalls = ref(0)
const itemCalls = ref(0)
watch(() => obj.value, (next, prev) => { if (next !== prev) objCalls.value++ }, { flush: 'sync' })
watch(() => props.cfg, (next, prev) => { if (next !== prev) cfgCalls.value++ }, { flush: 'sync' })
watch(() => list.value[index.value], (next, prev) => { if (next !== prev) itemCalls.value++ }, { flush: 'sync' })
function replace() { obj.value = { a: 1 }; index.value = 1 }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(options, { cfg: { k: 1 } })
  runWeChatLifecycle(child, 'attached')
  setWeChatProperties(child, { cfg: { k: 1 } })
  expect(child.data.cfgCalls).toBe(0)
  runWeChatLifecycle(child, 'ready')
  child.replace()
  setWeChatProperties(child, { cfg: { k: 1 } })
  await flushWeChatWatchers()
  expect(child.viewData).toMatchObject({ objCalls: 1, cfgCalls: 1, itemCalls: 1 })

  const changedBeforeReady = createWeChatInstance(options, { cfg: { k: 1 } })
  runWeChatLifecycle(changedBeforeReady, 'attached')
  setWeChatProperties(changedBeforeReady, { cfg: { k: 2 } })
  expect(changedBeforeReady.data.cfgCalls).toBe(1)
})

it('shallow-compares unknown getter results without repeating callbacks during a flush', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><view>{{ unrelated }}</view></template>
<script setup>
import { ref, watch } from 'vue'
const props = defineProps({ amount: Number })
const list = ref([1, 2, 3])
const obj = ref({ a: 1 })
const flag = ref(false)
const unrelated = ref(0)
watch(() => list.value.filter(x => x > 1), () => {})
watch(() => list.value.map(x => x), () => {})
watch(() => list.value.slice(), () => {})
watch(() => { const o = { ...props }; return o }, () => {})
watch(() => flag.value ? { a: 1 } : obj.value, () => {})
function updateUnrelated() { unrelated.value++ }
function append() { list.value = [1, 2, 3, 4] }
function switchBranch() { flag.value = true }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(options, { amount: 1 })
  child.properties = child.data
  runWeChatLifecycle(child, 'attached')
  const callbacks = child.__watcherEntries.map((entry: { cb: () => void }) => vi.spyOn(entry, 'cb'))
  const counts = () => callbacks.map((callback: { mock: { calls: unknown[] } }) => callback.mock.calls.length)

  child.updateUnrelated()
  await flushWeChatWatchers()
  expect(counts()).toEqual([0, 0, 0, 0, 0])

  child.append()
  await flushWeChatWatchers()
  expect(counts()).toEqual([1, 1, 1, 0, 0])

  setWeChatProperties(child, { amount: 2 })
  setWeChatProperties(child, { amount: 2 })
  await flushWeChatWatchers()
  expect(counts()).toEqual([1, 1, 1, 1, 0])
  expect(callbacks[3].mock.calls[0].slice(0, 2)).toEqual([{ amount: 2 }, { amount: 1 }])

  child.switchBranch()
  await flushWeChatWatchers()
  expect(counts()).toEqual([1, 1, 1, 1, 0])
})

it('compares fresh nested containers and each multi-source getter without recursive updates', async () => {
  await writeSources({
    'pages/index.vue': '<template><Card /></template><script setup>import Card from "../components/Card.vue"</script>',
    'components/Card.vue': `<template><view>{{ calls }}</view></template>
<script setup>
import { ref, watch } from 'vue'
const props = defineProps({ amount: Number })
const list = ref([{ n: 1 }])
const calls = ref(0)
watch([() => props.amount, () => ({ ...props })], () => { calls.value++ })
watch(() => [{ ...props }], () => { calls.value++ }, { deep: false })
watch(() => list.value.map(x => ({ ...x })), () => { calls.value++ })
function change() { list.value[0].n++ }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(options, { amount: 1 })
  child.properties = child.data
  runWeChatLifecycle(child, 'attached')
  await flushWeChatWatchers()
  expect(child.data.calls).toBe(0)
  setWeChatProperties(child, { amount: 2 })
  await flushWeChatWatchers()
  expect(child.data.calls).toBe(2)
  child.change()
  await flushWeChatWatchers()
  expect(child.data.calls).toBe(3)
})

it.each([
  'list.value.filter(item => item.active)',
  'list.value.slice(0, 2)',
  'list.value.map(item => ({ active: item.active })).filter(item => item.active)'
])('compares %s nested in a watcher result', async source => {
  await writeSources({
    'pages/index.vue': `<template><button @tap="change">{{ calls }}</button></template>
<script setup>
import { ref, watch } from 'vue'
const list = ref([{ active: true }])
const calls = ref(0)
watch(() => ({ l: ${source} }), () => { calls.value++ })
function change() { list.value.push({ active: true }) }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
  const page = createWeChatInstance(options)
  runWeChatLifecycle(page, 'onLoad')
  await flushWeChatWatchers()
  expect(page.data.calls).toBe(0)
  page.change()
  await flushWeChatWatchers()
  expect(page.data.calls).toBe(1)
})

it.each([
  ['', 'props', ''],
  ['', '() => ({ ...props })', ', deep: true'],
  ['', '() => ({ ...props })', ', deep: 1'],
  ['', '() => ({ ...props })', ', deep: false'],
  ['', '() => props', ', deep: true'],
  ['const all = computed(() => ({ ...props }))', 'all', '']
])('isolates declared props from native data: %s watch(%s%s)', async (setup, source, deep) => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><view>{{ calls }} {{ marker }} {{ model }}</view></template>
<script setup>
import { computed, inject, ref, watch } from 'vue'
const props = defineProps({ amount: Number })
const model = defineModel({ default: 5 })
const marker = inject('marker', 0)
const calls = ref(0)
${setup}
watch(${source}, () => { calls.value++ }, { flush: 'sync'${deep} })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(options, { amount: 1 })
  expect(child.properties).toHaveProperty('fmpInject')
  child.properties = child.data
  const warn = vi.spyOn(console, 'warn')
  try {
    runWeChatLifecycle(child, 'attached')
    expect(child.data.calls).toBe(0)
    const callback = vi.spyOn(child.__watcherEntries[0], 'cb')
    setWeChatProperties(child, { amount: 1 })
    await flushWeChatWatchers()
    expect(callback).not.toHaveBeenCalled()
    setWeChatProperties(child, { amount: 2 })
    await flushWeChatWatchers()
    expect(callback).toHaveBeenCalledTimes(1)
    const [next, old] = callback.mock.calls[0]!
    expect(next).toEqual({ amount: 2, modelValue: 5 })
    expect(old).toEqual({ amount: 1, modelValue: 5 })
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('16 轮上限'))
  } finally {
    warn.mockRestore()
  }
})

it.each([
  ['watchEffect', 'Object.keys(props)', ['amount', 'label'], ['amount', 'label']],
  ['watchPostEffect', '({ ...props })', { amount: 1, label: 'start' }, { amount: 2, label: 'next' }],
  ['watchSyncEffect', '({ ...props })', { amount: 1, label: 'start' }, { amount: 2, label: 'next' }]
] as const)('%s tracks standalone whole props without reacting to native data', async (api, read, initial, updated) => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/card-props.ts': 'export interface Props { amount: number; label?: string }',
    'components/Card.vue': `<template><view>{{ captured }} {{ runs }} {{ marker }}</view></template>
<script setup>
import { inject, ref, ${api} } from 'vue'
import type { Props } from './card-props'
const props = withDefaults(defineProps<Props>(), { label: 'start' })
const marker = inject('marker', 0)
const captured = ref(null)
const runs = ref(0)
${api}(() => {
  captured.value = ${read}
  runs.value++
})
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(options, { amount: 1 })
  expect(child.properties).toHaveProperty('fmpInject')
  child.properties = child.data
  runWeChatLifecycle(child, 'attached')
  await flushWeChatWatchers()
  expect(child.data).toMatchObject({ captured: initial, runs: 1 })

  child.setData({ nativeOnly: 10 })
  setWeChatProperties(child, { amount: 1 })
  await flushWeChatWatchers()
  expect(child.data.runs).toBe(1)

  setWeChatProperties(child, { amount: 2 })
  await flushWeChatWatchers()
  expect(child.data.runs).toBe(2)
  setWeChatProperties(child, { label: 'next' })
  await flushWeChatWatchers()
  expect(child.data).toMatchObject({ captured: updated, runs: 3 })
  expect(child.data.captured).toEqual(updated)
})

it('projects whole props from setup initializers, hooks, methods, watcher callbacks, and computed setters', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card :amount="1" /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><button id="inspect" @tap="tap">{{ dataOnly }} {{ marker }}</button></template>
<script setup>
import { computed, inject, onMounted, ref, watch } from 'vue'
const props = defineProps({ amount: Number })
const marker = inject('marker', 0)
const dataOnly = ref(9)
const alias = props
const copy = { ...props }
const mounted = ref(null)
const watched = ref(null)
const written = ref(null)
const tapped = ref(null)
const nested = computed(() => [0].map(function () { return { ...props } })[0])
const writable = computed({
  get() { return props.amount },
  set(value) { written.value = { value, props: { ...props } } }
})
onMounted(() => { mounted.value = { ...props } })
watch(() => props.amount, () => { watched.value = JSON.stringify(props) }, { flush: 'sync' })
function inspect(key) {
  return { keys: Object.keys(props), copy: { ...props }, dynamic: props[key] ?? null,
    direct: [props.amount, props?.amount, props['amount']] }
}
function tap() { tapped.value = [inspect('dataOnly'), inspect('amount')] }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const card = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(card.options, { amount: 1 })
  expect(child.properties).toHaveProperty('fmpInject')
  child.properties = child.data
  runWeChatLifecycle(child, 'attached')
  runWeChatLifecycle(child, 'ready')
  await flushWeChatWatchers()
  expect(child.data.alias).toEqual({ amount: 1 })
  expect(child.data.copy).toEqual({ amount: 1 })
  expect(child.data.mounted).toEqual({ amount: 1 })
  expect(child.data.nested).toEqual({ amount: 1 })

  setWeChatProperties(child, { amount: 2 })
  child.writable.value = 42
  dispatchWeChatEvent(child, card.wxml, '#inspect', 'tap')
  await flushWeChatWatchers()
  expect({ ...child.alias }).toEqual({ amount: 2 })
  expect(child.data.copy).toEqual({ amount: 1 })
  expect(child.data.watched).toBe('{"amount":2}')
  expect(child.data.nested).toEqual({ amount: 2 })
  expect(child.data.written).toEqual({ value: 42, props: { amount: 2 } })
  expect(child.data.tapped).toEqual([
    { keys: ['amount'], copy: { amount: 2 }, dynamic: null, direct: [2, 2, 2] },
    { keys: ['amount'], copy: { amount: 2 }, dynamic: 2, direct: [2, 2, 2] }
  ])
})

it('projects an empty props declaration without picking up native fields', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card /></template>
<script setup>import Card from '../components/Card.vue'</script>`,
    'components/Card.vue': `<template><view>{{ captured }}</view></template>
<script setup>
import { ref, watchEffect } from 'vue'
const props = defineProps({})
const captured = ref(null)
watchEffect(() => { captured.value = { ...props } })
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const { options } = await loadWeChatRegistration(join(root, 'dist'), 'components/Card', 'Component')
  const child = createWeChatInstance(options)
  child.properties = child.data
  runWeChatLifecycle(child, 'attached')
  await flushWeChatWatchers()
  expect(child.data.captured).toEqual({})
  const callback = vi.spyOn(child.__watcherEntries[0], 'cb')
  child.setData({ nativeOnly: 1 })
  await flushWeChatWatchers()
  expect(callback).not.toHaveBeenCalled()
})

it.each(['pre', 'sync', 'post'])('observes defineModel through native property and child writes (flush: %s)', async flush => {
  await writeSources({
    'pages/index.vue': `<template><Card v-model="value" /><button id="parent" @tap="inc" /></template>
<script setup>
import Card from '../components/Card.vue'
import { ref } from 'vue'
const value = ref(10)
function inc() { value.value++ }
</script>`,
    'components/Card.vue': `<template><view>{{ last }}<button id="child" @tap="inc" /></view></template>
<script setup>
import { ref, watch } from 'vue'
const model = defineModel()
const calls = ref(0)
const last = ref('')
function cb(next, prev) {
  calls.value++
  last.value = typeof prev + ':' + String(prev) + '→' + typeof next + ':' + String(next)
}
watch(model, cb, { immediate: true, flush: '${flush}' })
function inc() { model.value++ }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const card = await loadWeChatRegistration(output, 'components/Card', 'Component')
  const modelProperty = card.options.properties.modelValue
  const incomingValue = (value: unknown) => modelProperty.type?.name === 'String' ? String(value) : value
  const parent = createWeChatInstance(page.options)
  const child = createWeChatInstance(card.options, { modelValue: incomingValue(10) })
  const modelListener = parse(page.wxml).querySelector('card')!.getAttribute('bind:update:modelValue')!
  child.triggerEvent.mockImplementation((_event, detail) => parent[modelListener]({ detail }))
  runWeChatLifecycle(parent, 'onLoad')
  runWeChatLifecycle(child, 'attached')
  expect(child.data.last).toBe('undefined:undefined→number:10')
  dispatchWeChatEvent(parent, page.wxml, '#parent', 'tap')
  expect(parent.data.value).toBe(11)
  setWeChatProperties(child, { modelValue: incomingValue(parent.data.value) })
  expect(child.data.calls).toBe(flush === 'sync' ? 2 : 1)
  await flushWeChatWatchers()
  expect(child.data.last).toBe('number:10→number:11')
  dispatchWeChatEvent(child, card.wxml, '#child', 'tap')
  expect(child.triggerEvent).toHaveBeenCalledWith('update:modelValue', 12)
  expect([parent.data.value, child.data.modelValue]).toEqual([12, 12])
  await flushWeChatWatchers()
  expect(child.data.last).toBe('number:11→number:12')
  setWeChatProperties(child, { modelValue: incomingValue(parent.data.value) })
  await flushWeChatWatchers()
  expect(child.data.last).toBe('number:11→number:12')
  expect(child.data.calls).toBe(3)
  expect(modelProperty.type).toBeNull()
  setWeChatProperties(child, { modelValue: incomingValue('12') })
  await flushWeChatWatchers()
  expect(child.data.last).toBe('number:12→string:12')
  expect(child.data.calls).toBe(4)
})

it.each([
  ['watch(() => 1, () => {}, dynamicOptions)', '不支持此选项'],
  ['watch(dynamicSource(), () => {})', '不支持此监听源'],
  ['watch(() => 1, dynamicCallback())', '不支持此回调'],
  ['function nested() { watch(() => 1, () => {}) }', '只支持在 setup 顶层'],
  ["const value = inject('key'); watch(value, () => {})", '无法映射直接注入监听源'],
  ['watchEffect(() => window.sideEffect())', '无法静态追踪回调的响应式依赖'],
  ['onWatcherCleanup(() => {})', '清理回调须在可静态映射的 watcher 回调内注册']
])('rejects unsupported watcher at the source line: %s', async (code, detail) => {
  await writeSources({ 'pages/index.vue': `<template><view /></template>
<script setup>
import { watch, watchEffect, inject, onWatcherCleanup } from 'vue'
${code}
</script>` })
  const result = build()
  expect(result.status).toBe(1)
  expect(result.stdout + result.stderr).toMatch(new RegExp('pages/index\\.vue:4:.*' + detail))
})

it.each(['data-fmp-self', ':data-fmp-self'])('rejects the reserved .self marker attribute %s', async attribute => {
  await writeSources({ 'pages/index.vue': `<template>\n  <view ${attribute}="marker" />\n</template>` })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:2:.*data-fmp-self.*保留/)
})

it.each(['const __fmpSelfInstance = ref(0)', 'const { __fmpSelfInstance } = { __fmpSelfInstance: 0 }'])(
  'rejects the reserved .self instance binding: %s', async declaration => {
    await writeSources({ 'pages/index.vue': `<template><view @tap.self="hit" /></template>
<script setup>
import { ref } from 'vue'
${declaration}
function hit() {}
</script>` })
    const result = build()
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:4:.*__fmpSelfInstance.*保留/)
  }
)

it.each([
  ['<script setup>\ndefineProps({ __fmpSelfInstance: String })\n</script>', 3],
  ['<script setup lang="ts">\ndefineProps<{ __fmpSelfInstance?: string }>()\n</script>', 3],
  ['<script setup lang="ts">\ninterface Props { __fmpSelfInstance?: string }\nwithDefaults(defineProps<Props>(), {})\n</script>', 3],
  ["<script setup>\nconst model = defineModel('__fmpSelfInstance')\n</script>", 3],
  ['<script>\nexport default { data() { return { __fmpSelfInstance: 0 } } }\n</script>', 3],
  ['<script>\nimport { defineComponent } from "vue"\nexport default defineComponent({ data: () => ({ __fmpSelfInstance: 0 }) })\n</script>\n<script setup>const ready = true</script>', 4],
  ['<script>\nexport default { computed: { __fmpSelfInstance() { return 0 } } }\n</script>', 3],
  ['<script>\nexport default { methods: { __fmpSelfInstance() {} } }\n</script>', 3],
  ['<script>\nexport default { setup() { return { __fmpSelfInstance: 0 } } }\n</script>', 3]
])('rejects reserved .self prop, model and Options API data fields at their source line: %s', async (script, line) => {
  await writeSources({
    'pages/index.vue': `<template><Child /></template>
<script setup>import Child from '../components/Child.vue'</script>`,
    'components/Child.vue': `<template><view /></template>\n${script}`
  })
  const result = build()
  expect(result.status).toBe(1)
  expect(result.stdout + result.stderr).toMatch(new RegExp(`components/Child\\.vue:${line}:.*__fmpSelfInstance.*保留`))
})

it.each([
  ['props.amount', 'amount'],
  ["toRef(props, 'amount')", 'amount.value'],
  ['computed(() => props.amount)', 'amount.value']
])('provides a live readonly prop value: %s', async (source, access) => {
  const consumer = (write: boolean) => `<template><view>{{ amount }}</view></template>
<script setup>
import { inject } from 'vue'
const amount = inject('amount')
function read() { return ${access} }
${write ? 'function mutate() { amount.value++ }' : ''}
</script>`
  await writeSources({
    'pages/index.vue': `<template><Provider :amount="1" /></template>
<script setup>import Provider from '../components/Provider.vue'</script>`,
    'components/Provider.vue': `<template><Consumer /></template>
<script setup lang="ts">
import { provide, toRef, computed } from 'vue'
import Consumer from './Consumer.vue'
const props = defineProps<{ amount: number }>()
provide('amount', ${source})
</script>`,
    'components/Consumer.vue': consumer(false)
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const runtime = new Map<string, { exports: unknown }>()
  const provider = await loadWeChatRegistration(output, 'components/Provider', 'Component', runtime)
  const leaf = await loadWeChatRegistration(output, 'components/Consumer', 'Component', runtime)
  const parent = createWeChatInstance(provider.options, { amount: 1 })
  runWeChatLifecycle(parent, 'attached')
  const entry = /\['([^']+)',\s*(fmpProvide_\w+),\s*'o'\]/.exec(provider.wxml)!
  expect(entry).not.toBeNull()
  const child = createWeChatInstance(leaf.options, { fmpInject: { [entry[1]]: parent.data[entry[2]], fmpFunctions: { [entry[1]]: 'o' } } })
  runWeChatLifecycle(child, 'attached')
  expect(child.read()).toBe(1)
  setWeChatProperties(parent, { amount: 2 })
  expect(child.read()).toBe(2)
  expect(child.data.amount).toBe(2)
  await writeSources({ 'components/Consumer.vue': consumer(true) })
  const rejected = build()
  expect(rejected.status).toBe(1)
  expect(rejected.stdout + rejected.stderr).toMatch(/components\/Consumer\.vue:6:.*只读/)
})

it.each([
  ["const st = ref(props.x); provide('v', st)", 'v.value', 1, 1],
  ["provide('v', ref(props.x))", 'v.value', 1, 1],
  ["const st = reactive({ n: props.x }); provide('v', st)", 'v.n', 1, 1],
  ["const st = ref(props.x); watch(() => props.x, n => { st.value = n }); provide('v', st)", 'v.value', 1, 2],
  ["const get = () => props.x; provide('v', get)", 'v()', 1, 2],
  ["const up = () => emit('up', props.x); provide('v', up)", 'v()', undefined, undefined],
  ["const c = computed(() => props.x); provide('v', { c, f: () => props.x })", 'v.c.value + v.f()', 2, 4],
  ["const { x } = toRefs(props); provide('v', x)", 'v.value', 1, 2],
  ["const c = computed({ get: () => n.value + props.x, set(value) { n.value = value } }); provide('v', c)", 'v.value', 1, 2, 9],
  ["provide('v', computed({ get: () => props.x, set(value) { n.value = value } }))", 'v.value', 1, 2, 2]
] as const)('preserves existing injection semantics when providers read props: %s', async (statement, read, initial, updated, afterWrite) => {
  await writeSources({
    'pages/index.vue': `<template><Provider :x="1" /></template>
<script setup>import Provider from '../components/Provider.vue'</script>`,
    'components/Provider.vue': `<template><Consumer /></template>
<script setup>
import { provide, ref, reactive, computed, toRefs, watch } from 'vue'
import Consumer from './Consumer.vue'
const props = defineProps({ x: Number })
const emit = defineEmits(['up'])
const n = ref(0)
${statement}
</script>`,
    'components/Consumer.vue': `<template><view /></template>
<script setup>
import { inject } from 'vue'
const v = inject('v')
function read() { return ${read} }
${afterWrite === undefined ? '' : 'function write() { v.value = 7 }'}
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const output = join(root, 'dist')
  const runtime = new Map<string, { exports: unknown }>()
  const provider = await loadWeChatRegistration(output, 'components/Provider', 'Component', runtime)
  const consumer = await loadWeChatRegistration(output, 'components/Consumer', 'Component', runtime)
  const parent = createWeChatInstance(provider.options, { x: 1 })
  runWeChatLifecycle(parent, 'attached')
  const entry = /\['([^']+)',\s*(fmpProvide_\w+),\s*('o'|true)\]/.exec(provider.wxml)
  expect(entry, provider.wxml).not.toBeNull()
  const [, key, dataKey, mark] = entry!
  const child = createWeChatInstance(consumer.options, { fmpInject: { [key!]: parent.data[dataKey!], fmpFunctions: { [key!]: mark === 'true' ? true : 'o' } } })
  runWeChatLifecycle(child, 'attached')
  expect(child.read()).toBe(initial)
  setWeChatProperties(parent, { x: 2 })
  await flushWeChatWatchers()
  expect(child.read()).toBe(updated)
  if (statement.startsWith('const up')) expect(parent.triggerEvent.mock.calls.map(event => event[0])).toEqual(['up', 'up'])
  if (afterWrite !== undefined) {
    child.write()
    expect(parent.data.n).toBe(7)
    expect(child.read()).toBe(afterWrite)
  }
})

it.each(['pages/index.vue', 'screens/custom.vue', 'app.vue'].flatMap(file =>
  ['props.id', "toRef(props, 'id')", 'computed(() => props.id)'].map(value => [file, value] as const)
))('rejects component props provide in %s at the provide line: %s', async (file, value) => {
  const page = file === 'app.vue' ? 'pages/index.vue' : file
  await writeSources({
    'app.json': JSON.stringify({ pages: [page.replace(/\.vue$/, '')] }),
    [page]: '<template><view /></template>',
    [file]: `<template><view /></template>
<script setup>
import { provide, toRef, computed } from 'vue'
const props = defineProps({ id: String })
provide('v', ${value})
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toContain(`${file}:5: 无法生成内联 provide：页面和 app.vue 没有原生组件 props`)
})

it.each([
  ["provide('amount', props[key])", 'props 提供值必须使用静态属性'],
  ["function nested() { provide('amount', props.a) }", 'props 提供值须在 setup 顶层注册']
])('rejects unsupported prop provides at their source line: %s', async (statement, message) => {
  await writeSources({
    'pages/index.vue': `<template><view /></template>
<script setup>
import { provide } from 'vue'
const props = defineProps(['a', 'b'])
const key = Math.random() ? 'a' : 'b'
${statement}
</script>`
  })
  const result = build()
  expect(result.status).toBe(1)
  expect(result.stdout + result.stderr).toMatch(new RegExp(`pages/index\\.vue:6:.*${message}`))
})

it.each(['provide("amount", 1)', ''])('reports writing an injected non-live ref value: %s', async provider => {
  await writeSources({
    'app.vue': `<script setup>\nimport { provide } from 'vue'\n${provider}\n</script>`,
    'pages/index.vue': `<template><view>{{ amount }}</view></template>
<script setup>
import { inject, ref } from 'vue'
const amount = inject('amount', ref(1))
function hit() { amount.value++ }
</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:5:.*注入键 "amount".*\.value 写入无效/)
  const output = join(root, 'dist')
  const runtime = new Map<string, { exports: unknown }>()
  let appInstance: ReturnType<typeof createWeChatInstance>
  const app = await loadWeChatRegistration(output, 'app', 'App', runtime, { getApp: () => appInstance })
  appInstance = createWeChatInstance(app.options)
  runWeChatLifecycle(appInstance, 'onLaunch')
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page', runtime)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const instance = createWeChatInstance(page.options)
    runWeChatLifecycle(instance, 'onLoad')
    instance.hit()
    expect(instance.data.amount).toBe(1)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^pages\/index\.vue: 注入键 "amount".*实时 ref/))
  } finally {
    warn.mockRestore()
  }
})

it.each(['navigator', 'a'])('fails at the .prevent navigation listener on <%s>', async tag => {
  await writeSources({
    'pages/index.vue': `<template>
  <${tag} url="/pages/other" @tap.prevent="cancel">Navigate</${tag}>
</template>
<script setup>function cancel() {}</script>`
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:2:.*原生导航不能用 \.prevent 取消.*wx\.navigateTo/)
})

it.each(['build', 'dev'])('%s registers a component imported from the same pages directory with an existing native path', async command => {
  await writeSources({
    'pages/index.vue': '<template><Card label="local" /></template><script setup>import Card from "./Card.vue"</script>',
    'pages/Card.vue': '<template><view>{{ label }}</view></template><script setup>defineProps({ label: String })</script>'
  })
  const dist = join(root, 'dist')
  if (command === 'build') {
    const result = build()
    expect(result.status, result.stderr).toBe(0)
    await expectLocalComponent(dist)
    return
  }
  const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
  const closed = once(dev, 'close')
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  try {
    await vi.waitFor(() => expect(logs).toMatch(/新文件编译完成:[^\n]*pages\/Card\.vue/), { timeout: 5000 })
    await vi.waitFor(() => expectLocalComponent(dist))
  } finally {
    dev.kill()
    await closed
  }
})

async function expectLocalComponent(dist: string) {
  const pageDir = join(dist, 'pages')
  const config = JSON.parse(await readFile(join(pageDir, 'index.json'), 'utf8'))
  expect(config.usingComponents.card).toBe('./Card')
  const target = resolve(pageDir, config.usingComponents.card)
  for (const ext of ['.js', '.json', '.wxml', '.wxss']) await access(target + ext)
  expect(JSON.parse(await readFile(target + '.json', 'utf8')).component).toBe(true)
  expect(JSON.parse(await readFile(join(dist, 'app.json'), 'utf8')).pages).toEqual(['pages/index'])
  await loadWeChatRegistration(dist, 'pages/Card', 'Component')
}

it.each([
  { independent: false, page: 'pages/a/index', component: './components/Card' },
  { independent: true, page: 'pages/a', component: './Card' }
])('registers local native components in subpackages (independent=$independent)', async ({ independent, page, component }) => {
  const app = { pages: ['pages/index'], subpackages: [{ root: 'sub', pages: [page], ...(independent && { independent }) }] }
  const source = 'sub/' + page
  const target = join(dirname(source), component).replace(/\\/g, '/')
  await writeSources({
    [independent ? 'vue3mp.config.json' : 'app.json']: JSON.stringify(independent ? { app } : app),
    'pages/index.vue': '<template><view>home</view></template>',
    [source + '.vue']: `<template><Card /></template><script setup>import Card from '${component}.vue'</script>`,
    [target + '.vue']: '<template><view>{{ title }}</view></template><script setup>defineProps({ title: String })</script>'
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const dist = join(root, 'dist')
  const readConfig = async (name: string) => JSON.parse(await readFile(join(dist, name + '.json'), 'utf8'))
  expect(await readConfig(source)).toMatchObject({ usingComponents: { card: component } })
  expect(await readConfig(target)).toMatchObject({ component: true })
  for (const ext of ['.js', '.json', '.wxml', '.wxss']) await access(join(dist, target + ext))
  expect((await readConfig('app')).subpackages).toEqual(app.subpackages)
  const compiled = await loadWeChatRegistration(dist, target, 'Component')
  if (independent) expect(compiled.js).toContain("require('../runtime-injection.js')")
})

it('does not register type-only SFC imports as native components', async () => {
  await writeSources({
    'pages/index.vue': `<template><Card /></template><script setup lang="ts">
import type T from './missing.vue'
import Card from './Card.vue'
import type CardType from './Card.vue'
</script>`,
    'pages/Card.vue': '<template><view /></template>'
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const config = JSON.parse(await readFile(join(root, 'dist/pages/index.json'), 'utf8'))
  expect(config.usingComponents).toEqual({ card: './Card' })
})

it('preserves declared first routes in the main package and subpackages', async () => {
  await writeSources({
    'app.json': JSON.stringify({
      pages: ['pages/home'],
      subpackages: [{ root: 'sub', pages: ['pages/home'] }]
    }),
    'vue3mp.config.json': JSON.stringify({
      app: {
        pages: ['pages/about'],
        subPackages: [
          { root: 'sub', pages: ['pages/about'] },
          { root: 'offline', pages: ['pages/home', 'pages/about'], independent: true }
        ]
      }
    }),
    ...Object.fromEntries(['pages', 'sub/pages', 'offline/pages'].flatMap(directory =>
      ['home', 'about', 'index'].map(page => [`${directory}/${page}.vue`, '<template><view /></template>'])))
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const config = JSON.parse(await readFile(join(root, 'dist/app.json'), 'utf8'))
  expect(config.pages).toEqual(['pages/home', 'pages/about', 'pages/index'])
  expect(config.subpackages).toEqual([
    { root: 'sub', pages: ['pages/home', 'pages/about', 'pages/index'] },
    { root: 'offline', pages: ['pages/home', 'pages/about', 'pages/index'], independent: true }
  ])
})

it.each([
  ['app.json', false], ['vue3mp.config.json', false],
  ['app.json', true], ['vue3mp.config.json', true]
])('rejects component imports of declared pages from %s (subpackage=%s)', async (manifest, subpackage) => {
  const directory = subpackage ? 'sub/pages' : 'pages'
  const target = directory + '/other'
  const app = subpackage
    ? { pages: ['pages/home'], subPackages: [{ root: 'sub', pages: ['pages/index', 'pages/other'], independent: true }] }
    : { pages: [directory + '/index', target] }
  await writeSources({
    [manifest]: JSON.stringify(manifest === 'app.json' ? app : { app }),
    'pages/home.vue': '<template><view /></template>',
    [directory + '/index.vue']: `<template><Other /></template>
<script setup>
import Other from './other.vue'
</script>`,
    [target + '.vue']: '<template><view /></template>'
  })
  const result = build()
  expect(result.status, result.stdout + result.stderr).toBe(1)
  expect(result.stdout + result.stderr).toContain(directory + '/index.vue:3: 已声明的页面 "' + target + '"')
  const dist = join(root, 'dist')
  const generated = JSON.parse(await readFile(join(dist, 'app.json'), 'utf8'))
  const routes = subpackage ? generated.subpackages[0].pages : generated.pages
  expect(routes).toContain(subpackage ? 'pages/other' : target)
  expect(JSON.parse(await readFile(join(dist, target + '.json'), 'utf8')).component).not.toBe(true)
  await loadWeChatRegistration(dist, target, 'Page')
})

it('publishes a generic component inline object as instance data', async () => {
  await writeSources({
    'pages/index.vue': `<script setup>import Child from '../components/Child.vue'</script>
<template><Child
  :item="{ id: 42, meta: { tags: ['native'] } }"
/></template>`,
    'components/Child.vue': `<script setup lang="ts" generic="T extends { id: number }">defineProps<{ item: T }>()</script>
<template><view>{{ item.id }}</view></template>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(0)
  const route = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
  const key = /item="{{([\w$]+)}}"/.exec(route.wxml)?.[1]
  expect(key).toBeDefined()
  const instance = createWeChatInstance(route.options)
  expect(instance.data[key!]).toEqual({ id: 42, meta: { tags: ['native'] } })
})

it('points non-static inline component objects to explicit setup data', async () => {
  await writeSources({
    'pages/index.vue': `<script setup>import Child from '../components/Child.vue'</script>
<template><Child
  :item="{ id: row.id }"
/></template>`,
    'components/Child.vue': `<template><view>{{ item.id }}</view></template>
<script setup lang="ts" generic="T extends { id: number }">defineProps<{ item: T }>()</script>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(/pages\/index\.vue:3:.*无法静态提取内联对象.*computed/)
})

it('keeps dynamic object props for ordinary components, including loop-local values', async () => {
  await writeSources({
    'pages/index.vue': `<template><view>
<Child v-for="row in rows" :key="row.id" :item="{ id: row.id }" />
<Child :item="{ id: n }" />
</view></template>
<script setup>
import { ref } from 'vue'
import Child from '../components/Child.vue'
const rows = ref([{ id: 7 }])
const n = ref(2)
</script>`,
    'components/Child.vue': `<template><view>{{ item.id }}</view></template>
<script setup lang="ts">defineProps<{ item: { id: number } }>()</script>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(0)
  const { wxml } = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
  expect(wxml).toMatch(/wx:for-item="row"/)
  expect(wxml).toContain('item="{{ { id: row.id } }}"')
  expect(wxml).toContain('item="{{ { id: n } }}"')
})

it('diagnoses a page importing itself instead of registering a nonexistent component', async () => {
  await writeSources({
    'pages/index.vue': `<template><Self /></template>
<script setup>
import Self from './index.vue'
</script>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(/pages\/index\.vue:3:.*页面不能作为原生组件引用自身/)
})

it.each([
  ['Tree', 'Tree', 'tree', ''],
  ['MyTree', 'my-tree', 'my-tree', ''],
  ['Tree', 'Branch', 'branch', "import Branch from './Tree.vue'"]
])('registers recursive %s as <%s> and reaches four native component levels', async (file, tag, outputTag, imports) => {
  await writeSources({
    'pages/index.vue': '<template><view>Home</view></template>',
    [`components/nested/${file}.vue`]: `<script setup lang="ts">
${imports}
defineProps<{ n: number }>()
</script><template><view>{{ n }}<${tag} v-if="n > 0" :n="n - 1" /></view></template>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(0)
  const dist = join(root, 'dist')
  const route = `components/nested/${file}`
  const json = JSON.parse(await readFile(join(dist, route + '.json'), 'utf8'))
  expect(json.usingComponents[outputTag]).toBe(`./${file}`)
  const { wxml, options } = await loadWeChatRegistration(dist, route, 'Component')
  expect(options.properties.n.type.name).toBe('Number')
  const child = new RegExp(`<${outputTag}\\s(?:[^>"']|"[^"]*"|'[^']*')*>`).exec(wxml)?.[0] ?? ''
  const condition = /wx:if="{{([^}]+)}}"/.exec(wxml)?.[1]
  const childProp = /n="{{([^}]+)}}"/.exec(child)?.[1]
  expect(condition?.trim()).toBe('n > 0')
  expect(childProp?.trim()).toBe('n - 1')
  const levels = []
  let n = 3
  do {
    const instance = createWeChatInstance(options, { n })
    levels.push(instance.data.n)
    if (!new Function('n', `return ${condition}`)(instance.data.n)) break
    n = new Function('n', `return ${childProp}`)(instance.data.n)
  } while (levels.length < 6)
  expect(levels).toEqual([3, 2, 1, 0])
})

it.each([
  ['NoEnd', '', 'NoEnd'],
  ['Alias', "import Branch from './Alias.vue'", 'Branch'],
])('diagnoses unguarded direct recursion in %s', async (file, imports, tag) => {
  await writeSources({
    'pages/index.vue': '<template><view>Home</view></template>',
    [`components/${file}.vue`]: `<script setup>${imports}</script>
<template><view>
  <${tag} />
</view></template>`,
  })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(new RegExp(`${file}\\.vue:3:.*缺少终止条件`))
})

it('accepts recursion guarded by an ancestor v-for', async () => {
  await writeSources({
    'pages/index.vue': '<template><view>Home</view></template>',
    'components/Tree.vue': `<script setup>defineProps({ nodes: Array })</script>
<template><view><block v-for="node in nodes" :key="node.id"><Tree :nodes="node.children" /></block></view></template>`,
    'components/Branch.vue': `<script setup>defineProps({ end: Boolean })</script>
<template><view v-if="end" /><Branch v-else :end="true" /></template>`,
  })
  const result = build()
  expect(result.status, result.stderr).toBe(0)
  expect(await readFile(join(root, 'dist/components/Tree.wxml'), 'utf8')).toContain('wx:for="{{nodes}}"')
})

it('preserves separately scoped CSS module animations and their native step selectors', async () => {
  await writeSources({
    'pages/index.vue': `<template><view :class="[$style.a, theme.b]" /></template>
<style module scoped>
.a { animation: 1s linear pulse, 2s ease fade; animation-name: pulse, fade }
@keyframes pulse { from { opacity: 0 } 50% { opacity: .5 } to { opacity: 1 } }
</style>
<style module>@keyframes fade { to { opacity: 0 } }</style>
<style module="theme">
.b { -webkit-animation: pulse 1s; animation-name: pulse }
@-webkit-keyframes pulse { to { opacity: 0 } }
</style>`,
  })
  const result = build()
  expect(result.status, result.stderr).toBe(0)
  const wxss = await readFile(join(root, 'dist/pages/index.wxss'), 'utf8')
  const [, pulse, fade] = /animation:\s*1s linear ([\w-]+),\s*2s ease ([\w-]+)/.exec(wxss) ?? []
  const [, namedPulse] = /-webkit-animation:\s*([\w-]+) 1s/.exec(wxss) ?? []
  expect(pulse).toMatch(/^fmp-.*-pulse$/)
  expect(namedPulse).toMatch(/^fmp-.*-pulse$/)
  expect(namedPulse).not.toBe(pulse)
  expect(wxss).toMatch(new RegExp(`animation-name:\\s*${pulse},\\s*${fade}\\b`))
  expect(wxss).toContain(`@keyframes ${pulse}`)
  expect(wxss).toContain(`@keyframes ${fade}`)
  expect(wxss).toContain(`@-webkit-keyframes ${namedPulse}`)
  expect(wxss).not.toMatch(/(?:from|50%|to)\s*(?:\[data-v-|\.fmp-scope-)/)
})

it('compiles default and named CSS modules in WXSS, templates and useCssModule()', async () => {
  await writeSources({
    'pages/index.vue': `<script setup lang="ts">
import { useCssModule as css } from 'vue'
const sheet = css('theme')
const own = css()
const dynamicKey = 'hot'
const on = true
function choose() { return [own[dynamicKey], sheet.cool] }
</script>
<template>
  <view :class="$style.hot">{{ $style.hot }}</view>
  <view :class='theme["cool"]'>{{ sheet.cool }}</view>
  <view :class="{ [$style.hot]: on, [theme['cool']]: on }">keys</view>
  <view :class="\`\${$style.hot} x\`">template literal</view>
  <view v-for="$style in [{ hot: 'local' }]" :class="$style.hot" />
</template>
<style module>.hot { color: red } .hot.emphasis { color: pink }</style>
<style module="theme" lang="scss">.cool { &.extra { color: blue } }</style>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(0)
  const dist = join(root, 'dist')
  const { wxml, options, js } = await loadWeChatRegistration(dist, 'pages/index', 'Page')
  const wxss = await readFile(join(dist, 'pages/index.wxss'), 'utf8')
  const hot = /\.(fmp-[\w-]+-hot)\b/.exec(wxss)?.[1]
  const cool = /\.(fmp-[\w-]+-cool)\b/.exec(wxss)?.[1]
  expect(hot).toBeDefined()
  expect(cool).toBeDefined()
  expect(wxss).toMatch(new RegExp(`\\.${hot}\\.fmp-[\\w-]+-emphasis`))
  expect(wxss).not.toMatch(/\.(hot|cool|extra)\b/)
  expect(wxml).toContain(`class="${hot}"`)
  expect(wxml).toContain(`class="${cool}"`)
  const keys = wxml.match(/<view[^>]+>keys<\/view>/)?.[0]
  expect(keys).toContain(hot)
  expect(keys).toContain(cool)
  expect(keys).toContain('on')
  expect(wxml.match(/<view[^>]+>template literal<\/view>/)?.[0]).toContain(hot)
  expect(wxml).toContain('$style.hot') // v-for local, not the CSS module
  expect(js).not.toContain('useCssModule')
  const page = createWeChatInstance(options)
  runWeChatLifecycle(page, 'onLoad')
  expect(page.choose()).toEqual([hot, cool])
})

it('rejects a dynamic CSS module key on its template line', async () => {
  await writeSources({
    'pages/index.vue': '<template>\n<view :class="$style[key]" />\n</template>\n<style module>.hot { color: red }</style>'
  })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(/pages\/index\.vue:2:.*动态查找 CSS module.*useCssModule/)
})

it.each([
  [`<template><view :class="$style.hot" /></template>`, '模板 \\$style 需要'],
  [`<script setup>import { useCssModule } from 'vue'; useCssModule('missing')</script>
<template><view /></template>`, 'useCssModule 找不到模块 missing'],
  [`<template><view :class="{ [$style.hot + suffix]: active }" /></template>
<style module>.hot { color: red }</style>`, 'CSS module 对象键需要静态类名']
])('diagnoses missing modules and unresolvable module object keys', async (source, message) => {
  await writeSources({ 'pages/index.vue': source })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(new RegExp('pages/index\\.vue:1:.*' + message))
})

it('warns only in dev for invalid emit payloads and still dispatches the original payload', async () => {
  await writeSources({
    'pages/index.vue': '<template><view>Home</view></template>',
    'valid.ts': 'export const isValid = (n: number) => n > 0',
    'components/Child.vue': `<script setup lang="ts">
import { isValid } from '../valid'
import { ref } from 'vue'
const limit = ref(2)
const emit = defineEmits({
  choose: (n: number) => n > 0,
  imported: isValid,
  unchecked: null,
  local(n: number) { return n < limit.value },
  throwing: () => { throw new Error('failed validator') }
})
function send(n: number) { emit('choose', n) }
function other() { emit('imported', -1); emit('unchecked', -1) }
function useLocal() { emit('local', 3); limit.value = 4; emit('local', 3); emit('throwing', 5); emit('unchecked', 6) }
</script><template><button @tap="send(-1)">Invalid</button></template>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(0)
  const prod = await loadWeChatRegistration(join(root, 'dist'), 'components/Child', 'Component')
  expect(prod.js).not.toMatch(/fmpValidatedEmit|event validation failed/)
  await expect(access(join(root, 'dist/__fmp_setup'))).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(join(root, 'build.json'), '{}')
  const configured = spawnSync(process.execPath, [cli, 'build', '--config', 'build.json', '--output', 'configured-dist', '--app-id', 'touristappid'], {
    cwd: root, encoding: 'utf8', timeout: 10_000
  })
  expect(configured.status, configured.stderr).toBe(0)
  const configuredProd = await loadWeChatRegistration(join(root, 'configured-dist'), 'components/Child', 'Component')
  expect(configuredProd.js).not.toMatch(/fmpValidatedEmit|event validation failed/)

  const dev = spawn(process.execPath, [cli, 'dev', '--output', 'dev-dist', '--app-id', 'touristappid'], { cwd: root })
  const closed = once(dev, 'close')
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await vi.waitFor(() => expect(logs).toMatch(/新文件编译完成:[^\n]*components\/Child\.vue/), { timeout: 5_000 })
    const compiled = await loadWeChatRegistration(join(root, 'dev-dist'), 'components/Child', 'Component')
    const instance = createWeChatInstance(compiled.options)
    runWeChatLifecycle(instance, 'attached')
    dispatchWeChatEvent(instance, compiled.wxml, 'button', 'tap')
    expect(warn).toHaveBeenCalledWith('Invalid event arguments: event validation failed for event "choose".')
    expect(instance.triggerEvent).toHaveBeenCalledWith('choose', -1)
    instance.send(2)
    expect(warn).toHaveBeenCalledTimes(1)
    instance.other()
    expect(warn.mock.calls).toEqual([
      ['Invalid event arguments: event validation failed for event "choose".'],
      ['Invalid event arguments: event validation failed for event "imported".']
    ])
    expect(instance.triggerEvent.mock.calls).toEqual([['choose', -1], ['choose', 2], ['imported', -1], ['unchecked', -1]])
    instance.useLocal()
    expect(warn.mock.calls.slice(2)).toEqual([
      ['Invalid event arguments: event validation failed for event "local".'],
      ['Event validator threw for event "throwing".']
    ])
    expect(instance.triggerEvent.mock.calls.slice(4)).toEqual([['local', 3], ['local', 3], ['throwing', 5], ['unchecked', 6]])
  } finally {
    warn.mockRestore()
    dev.kill()
    await closed
  }
}, 15_000)
