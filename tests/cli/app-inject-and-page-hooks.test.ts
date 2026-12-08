import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { checkAndRemoveCliProject } from '../helpers/cli-output.js'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { parse } from 'node-html-parser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createWeChatInstance,
  dispatchWeChatEvent,
  flushWeChatWatchers,
  loadWeChatRegistration,
  runWeChatLifecycle,
  setWeChatProperties
} from '../helpers/native-wechat.js'

const cli = resolve('dist/cli/index.js')
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fuckmp-cli-app-inject-hooks-'))
})

afterEach(async () => {
  await checkAndRemoveCliProject(root)
})

async function writeSources(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, 'src', name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}

function injectPacket(wxml: string, tag: string, data: Record<string, unknown>) {
  const expr = parse(wxml).querySelector(tag)?.getAttribute('fmp-inject')
  expect(expr).toBeTruthy()
  const scope = { ...data }
  for (const [, name, body] of wxml.matchAll(/<wxs module="([^"]+)">([\s\S]*?)<\/wxs>/g)) {
    scope[name!] = runInNewContext(`(function(module) { ${body}; return module.exports })({})`)
  }
  return structuredClone(runInNewContext(`(${expr!.slice(2, -2)})`, scope))
}

function runCliBuild() {
  return spawnSync(
    process.execPath,
    [cli, 'build', '--input', join(root, 'src'), '--output', join(root, 'dist'), '--app-id', 'touristappid', '--clean'],
    { cwd: root, encoding: 'utf8' }
  )
}

function createNativeAppInstance(options: Record<string, any>) {
  const instance: Record<string, any> = { ...options }
  return instance
}

describe('App 级 provide/inject 与 composable 页面钩子 CLI 回归', () => {
  it('支持 composable 钩子中的全局 console 与有独立闭包的 customRef', async () => {
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/index'] }),
      'composables/useCustom.ts': `import { customRef as makeRef, onShow } from 'vue'
export function useCustom(initial: number) {
  const count = makeRef((track, trigger) => {
    let current = initial
    return {
      get() { track(); return current },
      set(value: number) { current = value },
    }
  })
  const published = makeRef((track, trigger) => {
    let value = initial
    return {
      get() { track(); return value },
      set(next: number) { value = next; trigger() },
    }
  })
  function advance() { count.value++; published.value++ }
  onShow(() => { console.log('composable customRef', published.value); advance() })
  return { count, published, advance }
}`,
      'pages/index.vue': `<template><view>{{ count }} · {{ published }}</view></template>
<script setup lang="ts">
import { useCustom } from '../composables/useCustom'
const { count, published } = useCustom(7)
</script>`,
    })
    const result = runCliBuild()
    expect(result.status, result.stderr).toBe(0)
    const { options } = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
    const first = createWeChatInstance(options)
    const second = createWeChatInstance(options)
    await runWeChatLifecycle(first, 'onLoad')
    await runWeChatLifecycle(second, 'onLoad')
    await runWeChatLifecycle(first, 'onShow')
    await flushWeChatWatchers()
    expect(first.data).toMatchObject({ count: 7, published: 8 })
    expect(second.data).toMatchObject({ count: 7, published: 7 })
  })

  it.each(['reactive', 'ref'])('App 的 %s 对象写入会同步到已打开和新开的页面', async (kind) => {
    const value = kind === 'ref' ? 'state.value' : 'state'
    const page = `<template><view>{{ state.count }}<button class="direct" @tap="advance">更新</button><button class="other" @tap="other">其他写入</button></view></template>
<script setup>
import { inject, ref } from 'vue'
const state = inject('state')
const bump = inject('bump')
const original = inject('plain')
const bound = inject('bound', { n: -1 })
const plain = ref(0)
function advance() { ${value}.count++; plain.value = original.n }
function other() {
  const alias = ${value}
  alias.count++
  ${value}.list.push(2)
  Object.assign(${value}, { count: 9 })
  bump(${value})
}
</script>`
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/index'] }),
      'app.vue': `<script setup>
import { provide, ${kind} } from 'vue'
const state = ${kind}({ count: 1, list: [1] })
const bump = value => { value.count++ }
const bound = { n: 3 }
provide('state', state)
provide('bump', bump)
provide('plain', { n: 1 })
provide('bound', bound)
</script>`,
      'pages/index.vue': page,
      'pages/other.vue': page
    })
    const built = runCliBuild()
    expect(built.status, built.stderr).toBe(0)
    const output = join(root, 'dist')
    const modules = new Map<string, { exports: unknown }>()
    const appReg = await loadWeChatRegistration(output, 'app', 'App', modules)
    const app = createNativeAppInstance(appReg.options)
    await runWeChatLifecycle(app, 'onLaunch')
    const registration = await loadWeChatRegistration(output, 'pages/index', 'Page', modules, { getApp: () => app })
    const first = createWeChatInstance(registration.options)
    const other = await loadWeChatRegistration(output, 'pages/other', 'Page', modules, { getApp: () => app })
    const second = createWeChatInstance(other.options)
    await runWeChatLifecycle(first, 'onLoad')
    await runWeChatLifecycle(second, 'onLoad')
    expect(first.data.state.count).toBe(1)
    expect(second.data.state.count).toBe(1)
    dispatchWeChatEvent(first, registration.wxml, '.direct', 'tap')
    await flushWeChatWatchers()
    expect(first.data.state.count).toBe(2)
    expect(second.data.state.count).toBe(2)
    expect(first.data.plain).toBe(1)
    expect(first.data.bound).toEqual({ n: 3 })
    dispatchWeChatEvent(first, registration.wxml, '.other', 'tap')
    await flushWeChatWatchers()
    const later = createWeChatInstance(other.options)
    await runWeChatLifecycle(later, 'onLoad')
    for (const page of [first, second, later]) expect(page.data.state).toEqual({ count: 10, list: [1, 2] })
  })

  it.each(['App', 'Page', 'Component'] as const)('builds live inline provides from %s', async kind => {
    const owner = kind === 'App' ? 'app' : kind === 'Page' ? 'pages/index' : 'components/Owner'
    const consumer = kind === 'App' ? 'pages/index' : 'components/Child'
    await writeSources({
      'pages/index.vue': '<template><view /></template>',
      [owner + '.vue']: `${kind === 'App' ? '' : '<template><Child /></template>'}
<script setup>
import { computed as derive, customRef, provide, reactive, readonly, ref, shallowRef, toRef } from 'vue'
${kind === 'App' ? '' : "import Child from '../components/Child.vue'"}
const b = ref(4)
const _fmpProvide = ref(30)
const numberKey = 'number'
const plainObject = { n: 12 }
const stateForRef = reactive({ n: 20 })
function bump() { b.value++; _fmpProvide.value++ }
provide('c', derive(() => ({ n: b.value })))
provide('ref', ref({ n: 1 }))
provide('reactive', reactive({ n: 2 }))
provide('shallow', shallowRef(3))
provide('ro', readonly(ref(7)))
provide('roReactive', readonly(reactive({ n: 8 })))
provide('roComputed', readonly(derive(() => b.value)))
provide('custom', customRef((track, trigger) => {
  let value = 9
  return { get() { track(); return value }, set(next) { value = next; trigger() } }
}))
provide('collision', _fmpProvide)
provide(numberKey, ref(10))
provide('plainReadonly', readonly(plainObject))
provide('text', \`text\`)
provide('propertyRef', toRef(stateForRef, 'n'))
provide('bump', bump)
</script>`,
      [consumer + '.vue']: `<template><button @tap="advance">{{ c.n }}</button></template>
<script setup>
import { computed, inject, isReadonly } from 'vue'
const c = inject('c')
const r = inject('ref')
const state = inject('reactive')
const shallow = inject('shallow')
const ro = inject('ro')
const roReactive = inject('roReactive')
const roComputed = inject('roComputed')
const custom = inject('custom')
const collision = inject('collision')
const number = inject('number')
const plainReadonly = inject('plainReadonly')
const text = inject('text')
const propertyRef = inject('propertyRef')
const bump = inject('bump')
const marked = computed(() => isReadonly(ro) && isReadonly(roReactive) && isReadonly(roComputed) && isReadonly(plainReadonly))
function advance() { bump(); r.n++; state.n++; number.value++; propertyRef.value++; if (!isReadonly(roReactive)) roReactive.n++ }
</script>`
    })
    const built = runCliBuild()
    const log = built.stdout + built.stderr
    expect(built.status, log).toBe(0)
    expect(log).not.toMatch(/provide\/inject 降级: provide/)
    const output = join(root, 'dist')
    const modules = new Map<string, { exports: unknown }>()
    const ownerReg = await loadWeChatRegistration(output, owner, kind, modules)
    const provider = kind === 'App' ? createNativeAppInstance(ownerReg.options) : createWeChatInstance(ownerReg.options)
    await runWeChatLifecycle(provider, kind === 'App' ? 'onLaunch' : kind === 'Page' ? 'onLoad' : 'attached')
    const registration = await loadWeChatRegistration(output, consumer, kind === 'App' ? 'Page' : 'Component', modules)
    const props = kind === 'App' ? {} : { fmpInject: injectPacket(ownerReg.wxml, 'child', provider.viewData) }
    const instance = createWeChatInstance(registration.options, props)
    await runWeChatLifecycle(instance, kind === 'App' ? 'onLoad' : 'attached')
    expect(instance.data).toMatchObject({
      c: { n: 4 }, r: { n: 1 }, state: { n: 2 }, shallow: 3, ro: 7, roReactive: { n: 8 },
      roComputed: 4, custom: 9, collision: 30, number: 10, propertyRef: 20, plainReadonly: { n: 12 }, text: 'text', marked: true
    })
    dispatchWeChatEvent(instance, registration.wxml, 'button', 'tap')
    await flushWeChatWatchers()
    if (kind !== 'App') {
      setWeChatProperties(instance, { fmpInject: injectPacket(ownerReg.wxml, 'child', provider.viewData) })
      await flushWeChatWatchers()
    }
    expect(instance.data).toMatchObject({
      c: { n: 5 }, r: { n: 2 }, state: { n: 3 }, ro: 7, roReactive: { n: 8 }, roComputed: 5, collision: 31, number: 11, propertyRef: 21
    })
  })

  it.each([
    "provide('x', Math.random())",
    "provide('x', computed(Math.random))",
    "provide('x', readonly(getValue()))",
    "provide(key, ref(1))",
    "provide(key, 'dark')",
    "provide('x', { ...globalThis })"
  ])('fails at the source line for unsupported inline calls: %s', async source => {
    await writeSources({
      'app.vue': `<script setup>
import { computed, provide, readonly, ref } from 'vue'
let key = 'x'
${source}
</script>`,
      'pages/index.vue': '<template><view /></template>'
    })
    const result = runCliBuild()
    const log = result.stdout + result.stderr
    expect(result.status, log).toBe(1)
    expect(log).toMatch(/app\.vue:4:.*无法生成内联 provide/)
    expect(log).toContain('再传给 provide')
  })

  it.each([
    { initializer: 'ref({ n: 1 })', expression: 'readonly(source)', target: 'value.value' },
    { initializer: 'reactive({ n: 1 })', expression: 'readonly(source)', target: 'value.n' },
    { initializer: 'reactive({ n: 1 })', expression: 'locked', target: 'value.n' },
    { initializer: 'ref({ n: 1 })', expression: 'readonly(ref(1))', target: 'value.value' },
    { initializer: 'reactive({ n: 1 })', expression: 'readonly(reactive({ n: 1 }))', target: 'value.n' }
  ])('rejects an injected write to $expression at the consumer line', async ({ initializer, expression, target }) => {
    await writeSources({
      'app.vue': `<script setup>
import { provide, ref, reactive, readonly } from 'vue'
const source = ${initializer}
const locked = readonly(source)
provide('value', ${expression})
</script>`,
      'pages/index.vue': `<template><button @tap="bump">写入</button></template>
<script setup>
import { inject } from 'vue'
const value = inject('value')
function bump() { ${target}++ }
</script>`
    })
    const result = runCliBuild()
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).toMatch(/pages\/index\.vue:5:.*不能修改只读注入值 "value"/)
  })

  it.each([true, false])('checks template descendants without overriding a mutable shadow (readonly=%s)', async locked => {
    await writeSources({
      'app.vue': `<script setup>
import { provide, reactive, readonly } from 'vue'
const value = reactive({ n: 1 })
provide('value', readonly(value))
</script>`,
      'pages/index.vue': `<template><Child /></template><script setup>
import { provide, reactive, readonly } from 'vue'
import Child from '../components/Child.vue'
const value = reactive({ n: 2 })
provide('value', ${locked ? 'readonly(value)' : 'value'})
</script>`,
      'components/Child.vue': `<template><button @tap="bump">写入</button></template>
<script setup>
import { inject } from 'vue'
const value = inject('value')
function bump() { const alias = value; alias.n++ }
</script>`
    })
    const result = runCliBuild()
    const log = result.stdout + result.stderr
    expect(result.status, log).toBe(locked ? 1 : 0)
    if (locked) expect(log).toMatch(/components\/Child\.vue:5:.*不能修改只读注入值 "value"/)
  })

  it.each([
    ['App', "provide('locked', readonly(reactive({ n: 7 })))", false],
    ['Page', "const source = reactive({ n: 7 }); provide('locked', readonly(source))", false],
    ['App', "const locked = readonly(reactive({ n: 7 })); provide('locked', locked)", true],
    ['Page', "const locked = readonly(reactive({ n: 7 })); provide('locked', locked)", true],
    ['Component', "const locked = readonly(reactive({ n: 7 })); provide('locked', locked)", true]
  ] as const)('keeps %s readonly reactive injections readable and guarded (%s)', async (kind, source, named) => {
    const owner = kind === 'App' ? 'app' : kind === 'Page' ? 'pages/index' : 'components/Owner'
    const consumer = kind === 'App' ? 'pages/index' : 'components/Child'
    await writeSources({
      'pages/index.vue': '<template><view /></template>',
      [owner + '.vue']: `${kind === 'App' ? '' : `<template><view>${named ? '{{ locked.n }}' : ''}<Child /></view></template>`}
<script setup>
import { computed, provide, reactive, readonly, ref } from 'vue'
${kind === 'App' ? '' : "import Child from '../components/Child.vue'"}
${source}
const writable = reactive({ n: 10 })
provide('writable', writable)
${kind === 'App' ? "const b = ref(4); const c = computed(() => ({ n: b.value })); provide('c', c)" : ''}
</script>`,
      [consumer + '.vue']: `<template><button @tap="advance">{{ locked.n }} / {{ writable.n }}</button></template>
<script setup>
import { inject, isReadonly, computed } from 'vue'
const locked = inject('locked')
const writable = inject('writable')
${kind === 'App' ? "const c = inject('c')" : ''}
const marked = computed(() => isReadonly(locked))
function advance() { if (!isReadonly(locked)) locked.n++; writable.n++ }
function mutateIndirectly() { (() => locked)().n++ }
</script>`
    })
    const built = runCliBuild()
    const log = built.stdout + built.stderr
    expect(built.status, log).toBe(0)
    expect(log).not.toMatch(/provide\/inject 降级: provide/)
    const output = join(root, 'dist')
    const modules = new Map<string, { exports: unknown }>()
    const ownerReg = await loadWeChatRegistration(output, owner, kind, modules)
    const provider = kind === 'App' ? createNativeAppInstance(ownerReg.options) : createWeChatInstance(ownerReg.options)
    await runWeChatLifecycle(provider, kind === 'App' ? 'onLaunch' : kind === 'Page' ? 'onLoad' : 'attached')
    if (named) {
      if (kind === 'App') expect(provider.getLocked().n).toBe(7)
      else {
        expect(ownerReg.wxml).toContain('{{locked.n}}')
        expect(provider.viewData.locked.n).toBe(7)
      }
    }
    const registration = await loadWeChatRegistration(output, consumer, kind === 'App' ? 'Page' : 'Component', modules)
    const props = kind === 'App' ? {} : { fmpInject: injectPacket(ownerReg.wxml, 'child', provider.viewData) }
    const instance = createWeChatInstance(registration.options, props)
    await runWeChatLifecycle(instance, kind === 'App' ? 'onLoad' : 'attached')
    expect(instance.data).toMatchObject({ locked: { n: 7 }, marked: true, writable: { n: 10 } })
    if (kind === 'App') {
      expect(provider.getC()).toEqual({ n: 4 })
      expect(instance.data.c).toEqual({ n: 4 })
    }
    dispatchWeChatEvent(instance, registration.wxml, 'button', 'tap')
    await flushWeChatWatchers()
    expect(instance.data).toMatchObject({ locked: { n: 7 }, writable: { n: 11 } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      instance.mutateIndirectly()
      expect(warn).toHaveBeenCalledWith('不能写入只读属性: n')
      expect(instance.data.locked.n).toBe(7)
    } finally {
      warn.mockRestore()
    }
  })

  it.each([
    ['if (!isReadonly(value)) value.value++', true],
    ['if (isReadonly(value)) return; else value.value++', true],
    ['if (isReadonly(value)) return; value.value++', true],
    ['!isReadonly(value) && value.value++', true],
    ['if (!isReadonly(other)) value.value++', false],
    ['if (isReadonly(value)) value.value++', false]
  ])('tracks readonly guards by binding and branch: %s', async (body, allowed) => {
    await writeSources({
      'pages/index.vue': `<template><Child /></template><script setup>
import { provide, ref, readonly } from 'vue'
import Child from '../components/Child.vue'
const count = ref(1)
provide('value', readonly(count))
</script>`,
      'components/Child.vue': `<template><button @tap="bump">{{ value }}</button></template>
<script setup>
import { inject, ref, isReadonly } from 'vue'
const value = inject('value', ref(-1))
const other = inject('other', ref(0))
function bump() { ${body} }
</script>`
    })
    const result = runCliBuild()
    const logs = result.stdout + result.stderr
    expect(result.status, logs).toBe(allowed ? 0 : 1)
    if (!allowed) expect(logs).toMatch(/components\/Child\.vue:6:.*不能修改只读注入值 "value"/)
  })

  it.each(['value.list.push(2)', 'Object.assign(value, { n: 2 })', 'increment(value)'])(
    'rejects a statically visible readonly mutation via %s', async mutation => {
      await writeSources({
        'app.vue': `<script setup>
import { provide, reactive, readonly } from 'vue'
const value = reactive({ n: 1, list: [1] })
provide('value', readonly(value))
</script>`,
        'pages/index.vue': `<template><button @tap="bump" /></template>
<script setup>
import { inject } from 'vue'
const value = inject('value')
function increment(target) { target.n++ }
function bump() { ${mutation} }
</script>`
      })
      const result = runCliBuild()
      const logs = result.stdout + result.stderr
      expect(result.status, logs).toBe(1)
      expect(logs).toMatch(/pages\/index\.vue:6:.*不能修改只读注入值 "value"/)
    }
  )

  it('reports a readonly injection write after a single-file dev edit', async () => {
    const page = (body: string) => `<template><button @tap="bump">{{ value }}</button></template>
<script setup>
import { inject } from 'vue'
const value = inject('value')
function bump() { ${body} }
</script>`
    await writeSources({
      'app.vue': `<script setup>
import { provide, ref, readonly } from 'vue'
const value = ref(1)
provide('value', readonly(value))
</script>`,
      'pages/index.vue': page('console.log(value.value)')
    })
    const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
    const closed = once(dev, 'close')
    let logs = ''
    dev.stdout.on('data', chunk => { logs += chunk })
    dev.stderr.on('data', chunk => { logs += chunk })
    try {
      await vi.waitFor(() => expect(logs).toMatch(/新文件编译完成:[^\n]*pages\/index\.vue/), { timeout: 5000 })
      await writeSources({ 'pages/index.vue': page('value.value++') })
      await vi.waitFor(() => expect(logs).toMatch(/pages\/index\.vue:5:.*不能修改只读注入值 "value"/), { timeout: 5000 })
      expect(dev.exitCode).toBeNull()
    } finally {
      dev.kill()
      await closed
    }
  }, 15_000)

  it('passes page injections through default dev and recovers after guarding a readonly write', async () => {
    const childSource = (body: string) => `<template><button @tap="mutate">{{ value }}</button></template>
<script setup>
import { inject, isReadonly, ref } from 'vue'
const value = inject('value', ref(-1))
function mutate() { ${body} }
</script>`
    await writeSources({
      'pages/index.vue': `<template><Child /></template>
<script setup>
import { provide, readonly, ref } from 'vue'
import Child from '../components/Child.vue'
const value = ref(7)
provide('value', readonly(value))
</script>`,
      'components/Child.vue': childSource('console.log(value.value)')
    })
    const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
    const closed = once(dev, 'close')
    let logs = ''
    dev.stdout.on('data', chunk => { logs += chunk })
    dev.stderr.on('data', chunk => { logs += chunk })
    async function loadChild() {
      const output = join(root, 'dist')
      const modules = new Map<string, { exports: unknown }>()
      const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page', modules)
      const childReg = await loadWeChatRegistration(output, 'components/Child', 'Component', modules)
      const page = createWeChatInstance(pageReg.options)
      await runWeChatLifecycle(page, 'onLoad')
      const fmpInject = injectPacket(pageReg.wxml, 'child', page.viewData)
      const child = createWeChatInstance(childReg.options, { fmpInject })
      await runWeChatLifecycle(child, 'attached')
      expect(child.data.value).toBe(7)
      return { child, page, wxml: childReg.wxml }
    }
    try {
      await vi.waitFor(() => loadChild(), { timeout: 5000 })
      await writeSources({ 'components/Child.vue': childSource('value.value++') })
      await vi.waitFor(() => expect(logs).toMatch(/components\/Child\.vue:5:.*不能修改只读注入值 "value"/), { timeout: 5000 })
      expect(logs).toContain('!isReadonly(value)')

      const afterError = logs.length
      await writeSources({ 'components/Child.vue': childSource('if (!isReadonly(value)) value.value++') })
      await vi.waitFor(() => expect(logs.slice(afterError)).toMatch(/文件重新编译完成:[^\n]*components\/Child\.vue/), { timeout: 5000 })
      const { child, wxml } = await loadChild()
      dispatchWeChatEvent(child, wxml, 'button', 'tap')
      await flushWeChatWatchers()
      expect(child.data.value).toBe(7)

      const afterGuard = logs.length
      const providerSource = join(root, 'src/pages/index.vue')
      await writeSources({ 'pages/index.vue': (await readFile(providerSource, 'utf8')).replace('readonly(value)', 'value') })
      await vi.waitFor(() => expect(logs.slice(afterGuard)).toMatch(/文件重新编译完成:[^\n]*pages\/index\.vue/), { timeout: 5000 })
      const writable = await loadChild()
      dispatchWeChatEvent(writable.child, writable.wxml, 'button', 'tap')
      await flushWeChatWatchers()
      expect(writable.page.data.value).toBe(8)
      expect(writable.child.data.value).toBe(8)
    } finally {
      dev.kill()
      await closed
    }
  }, 20_000)

  it('explains why a mutable plain variable cannot be provided natively', async () => {
    await writeSources({
      'app.vue': `<script setup>
import { provide } from 'vue'
let value = { n: 1 }
provide('value', value)
</script>`,
      'pages/index.vue': '<template><view /></template>'
    })
    const result = runCliBuild()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stdout + result.stderr).toMatch(/app\.vue:4:.*无法静态解析.*静态 const 字面量、具名 reactive 或 ref/)
  })

  it('uses inject defaults for expired provider tokens without overriding provided null', async () => {
    await writeSources({
      'pages/index.vue': `<template><Child /></template><script setup>
import { provide, reactive } from 'vue'
import Child from '../components/Child.vue'
const state = reactive({ n: 1 })
provide('state', state)
provide('callback', () => 'provided')
provide('nullable', null)
</script>`,
      'components/Child.vue': `<template><view>{{ state.n }} {{ result }} {{ nullable }}</view></template>
<script setup>
import { inject, computed } from 'vue'
const state = inject('state', () => ({ n: 7 }), true)
const callback = inject('callback', () => 'fallback')
const nullable = inject('nullable', 'not null')
const result = computed(() => callback())
</script>`
    })
    const built = runCliBuild()
    expect(built.status, built.stdout + built.stderr).toBe(0)
    const output = join(root, 'dist')
    const modules = new Map<string, { exports: unknown }>()
    const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page', modules)
    const childReg = await loadWeChatRegistration(output, 'components/Child', 'Component', modules)
    const page = createWeChatInstance(pageReg.options)
    runWeChatLifecycle(page, 'onLoad')
    await flushWeChatWatchers()
    const fmpInject = injectPacket(pageReg.wxml, 'child', page.viewData)
    const mountChild = () => {
      const child = createWeChatInstance(childReg.options, { fmpInject })
      runWeChatLifecycle(child, 'attached')
      return child
    }
    expect(mountChild().data).toMatchObject({ state: { n: 1 }, result: 'provided', nullable: null })
    runWeChatLifecycle(page, 'onUnload')
    expect(mountChild().data).toMatchObject({ state: { n: 7 }, result: 'fallback', nullable: null })
  })

  it('可同时修改提供方对象与本地 reactive 注入默认值，且不告警', async () => {
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/index'] }),
      'app.vue': `<script setup>
import { provide, reactive } from 'vue'
const shared = reactive({ count: 10 })
provide('shared', shared)
</script>`,
      'pages/index.vue': `<template><view>{{ shared.count }} · {{ local.count }}<button @tap="advance">更新</button></view></template>
<script setup>
import { inject, reactive } from 'vue'
const shared = inject('shared', () => reactive({ count: 1 }), true)
const local = inject('missing', () => reactive({ count: 1 }), true)
function advance() { shared.count++; local.count++ }
</script>`,
    })
    const built = runCliBuild()
    expect(built.status, built.stderr).toBe(0)
    expect(built.stdout + built.stderr).not.toMatch(/仅在实际使用本地默认值时生效/)
    const output = join(root, 'dist')
    const modules = new Map<string, { exports: unknown }>()
    const appReg = await loadWeChatRegistration(output, 'app', 'App', modules)
    const app = createNativeAppInstance(appReg.options)
    await runWeChatLifecycle(app, 'onLaunch')
    const registration = await loadWeChatRegistration(output, 'pages/index', 'Page', modules, { getApp: () => app })
    const page = createWeChatInstance(registration.options)
    await runWeChatLifecycle(page, 'onLoad')
    dispatchWeChatEvent(page, registration.wxml, 'button', 'tap')
    await flushWeChatWatchers()
    expect(page.data.shared.count).toBe(11)
    expect(app.data.shared.count).toBe(11)
    expect(page.data.local.count).toBe(2)
  })

  it('app.vue 提供的静态与响应式 provide 能被页面及子组件接收并响应更新', async () => {
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/index'] }),
      'app.vue': `<script setup>
import { provide, ref, computed, readonly, shallowRef, customRef } from 'vue'
provide('globalToken', 'provided')
const count = ref(1)
const doubled = computed(() => count.value * 2)
const locked = readonly(count)
const shallow = shallowRef(10)
const custom = customRef((track, trigger) => {
  let value = 100
  return {
    get() { track(); return value },
    set(next) { value = next; trigger() }
  }
})
const bump = () => { count.value += 1; shallow.value += 1; custom.value += 1 }
provide('sharedCount', count)
provide('bumpShared', bump)
provide('appDoubled', doubled)
provide('locked', locked)
provide('shallow', shallow)
provide('custom', custom)
provide('lastWins', 'first')
provide('lastWins', 'last')
</script>`,
      'components/Badge.vue': `<template>
  <text>{{ token }}|{{ count }}</text>
</template>
<script setup>
import { inject } from 'vue'
const token = inject('globalToken', 'missing')
const count = inject('sharedCount', 0)
</script>`,
      'pages/index.vue': `<template>
  <view>
    <text>{{ token }}|{{ fallback }}|{{ count }}|{{ doubled }}</text>
    <text>{{ appDoubled }}|{{ locked }}|{{ shallow }}|{{ custom }}|{{ lastWins }}</text>
    <button class="bump" @tap="onBump">bump</button>
    <Badge />
  </view>
</template>
<script setup>
import { computed, inject } from 'vue'
import Badge from '../components/Badge.vue'

const token = inject('globalToken', 'missing')
const fallback = inject('notProvided', 'default-val')
const count = inject('sharedCount', 0)
const bump = inject('bumpShared', () => {})
const doubled = computed(() => count.value * 2)
const appDoubled = inject('appDoubled', -1)
const locked = inject('locked', -1)
const shallow = inject('shallow', -1)
const custom = inject('custom', -1)
const lastWins = inject('lastWins', 'missing')

function onBump() {
  bump()
}
</script>`
    })

    const build = runCliBuild()
    expect(build.status, build.stdout + build.stderr).toBe(0)

    const output = join(root, 'dist')
    const runtimeModules = new Map<string, { exports: unknown }>()
    const appReg = await loadWeChatRegistration(output, 'app', 'App', runtimeModules)
    const appInstance = createNativeAppInstance(appReg.options)
    runWeChatLifecycle(appInstance, 'onLaunch', {})

    const globals = {
      getApp: () => appInstance
    }
    const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page', runtimeModules, globals)
    const badgeReg = await loadWeChatRegistration(output, 'components/Badge', 'Component', runtimeModules, globals)

    const page = createWeChatInstance(pageReg.options)
    runWeChatLifecycle(page, 'onLoad', {})
    await flushWeChatWatchers()

    expect(page.data.token).toBe('provided')
    expect(page.data.fallback).toBe('default-val')
    expect(page.data.count).toBe(1)
    expect(page.data.doubled).toBe(2)
    expect(page.data).toMatchObject({ appDoubled: 2, locked: 1, shallow: 10, custom: 100, lastWins: 'last' })

    const badge = createWeChatInstance(badgeReg.options)
    runWeChatLifecycle(badge, 'attached')
    await flushWeChatWatchers()
    expect(badge.data.token).toBe('provided')
    expect(badge.data.count).toBe(1)

    dispatchWeChatEvent(page, pageReg.wxml, 'button.bump', 'tap')
    await flushWeChatWatchers()

    expect(page.data.count).toBe(2)
    expect(page.data.doubled).toBe(4)
    expect(page.data).toMatchObject({ appDoubled: 4, locked: 2, shallow: 11, custom: 101 })
    expect(badge.data.count).toBe(2)

    runWeChatLifecycle(page, 'onUnload')
    runWeChatLifecycle(badge, 'detached')
    appInstance.bump()
    await flushWeChatWatchers()
    expect(page.data.count).toBe(2)
    expect(badge.data.count).toBe(2)
  })

  it('页面级 provide 覆盖 app.vue 的同名 provide', async () => {
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/index'] }),
      'app.vue': `<script setup>
import { provide } from 'vue'
provide('theme', 'app-dark')
</script>`,
      'components/Child.vue': `<template><text>{{ theme }}</text></template>
<script setup>
import { inject } from 'vue'
const theme = inject('theme', 'missing')
</script>`,
      'pages/index.vue': `<template><Child /></template>
<script setup>
import { provide } from 'vue'
import Child from '../components/Child.vue'
provide('theme', 'page-light')
</script>`
    })

    const build = runCliBuild()
    expect(build.status, build.stdout + build.stderr).toBe(0)

    const output = join(root, 'dist')
    const runtimeModules = new Map<string, { exports: unknown }>()
    const appReg = await loadWeChatRegistration(output, 'app', 'App', runtimeModules)
    const appInstance = createNativeAppInstance(appReg.options)
    runWeChatLifecycle(appInstance, 'onLaunch', {})

    const globals = { getApp: () => appInstance }
    const pageReg = await loadWeChatRegistration(output, 'pages/index', 'Page', runtimeModules, globals)
    const childReg = await loadWeChatRegistration(output, 'components/Child', 'Component', runtimeModules, globals)
    const page = createWeChatInstance(pageReg.options)
    runWeChatLifecycle(page, 'onLoad', {})
    await flushWeChatWatchers()

    const injectExpr = parse(pageReg.wxml).querySelector('child')?.getAttribute('fmp-inject')
    expect(injectExpr).toBeTruthy()
    const scope: Record<string, unknown> = { ...page.viewData }
    for (const [, name, body] of pageReg.wxml.matchAll(/<wxs module="([^"]+)">([\s\S]*?)<\/wxs>/g)) {
      scope[name!] = runInNewContext(`(function(module) { ${body}; return module.exports })({})`)
    }
    const fmpInject = runInNewContext(`(${injectExpr!.slice(2, -2)})`, scope)

    const child = createWeChatInstance(childReg.options, { fmpInject })
    runWeChatLifecycle(child, 'attached')
    await flushWeChatWatchers()
    expect(child.data.theme).toBe('page-light')
  })

  it.each(['Page', 'Component'] as const)('%s 提供的响应式对象可由自身模板的子组件写入', async (kind) => {
    const owner = kind === 'Page' ? 'pages/index' : 'components/Owner'
    await writeSources({
      'pages/index.vue': '<template><view /></template>',
      [owner + '.vue']: `<template><view>{{ state.count }}<Child /></view></template>
<script setup>
import { provide, reactive } from 'vue'
import Child from '../components/Child.vue'
const state = reactive({ count: 1 })
provide('state', state)
</script>`,
      'components/Child.vue': `<template><button @tap="bump">{{ state.count }}</button></template>
<script setup>
import { inject } from 'vue'
const state = inject('state')
function bump() { state.count++ }
</script>`
    })
    const built = runCliBuild()
    expect(built.status, built.stdout + built.stderr).toBe(0)
    const output = join(root, 'dist')
    const modules = new Map<string, { exports: unknown }>()
    const ownerReg = await loadWeChatRegistration(output, owner, kind, modules)
    const childReg = await loadWeChatRegistration(output, 'components/Child', 'Component', modules)
    const parent = createWeChatInstance(ownerReg.options)
    runWeChatLifecycle(parent, kind === 'Page' ? 'onLoad' : 'attached')
    await flushWeChatWatchers()
    const fmpInject = injectPacket(ownerReg.wxml, 'child', parent.viewData)
    const child = createWeChatInstance(childReg.options, { fmpInject })
    const peer = createWeChatInstance(childReg.options, { fmpInject: structuredClone(fmpInject) })
    runWeChatLifecycle(child, 'attached')
    runWeChatLifecycle(peer, 'attached')
    expect(child.data.state.count).toBe(1)
    dispatchWeChatEvent(child, childReg.wxml, 'button', 'tap')
    await flushWeChatWatchers()
    for (const instance of [parent, child, peer]) expect(instance.viewData.state.count).toBe(2)
  })

  it('页面 composable 支持生命周期钩子（vue 与 @dcloudio/uni-app 导入）且多处注册全部执行', async () => {
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/index'] }),
      'composables/usePageA.ts': `import { ref, onLoad, onShow, onReachBottom } from 'vue'

export function usePageA() {
  const trace = ref('')
  onLoad((opts: { from?: string }) => {
    trace.value += 'a:load:' + (opts?.from || '') + ';'
  })
  onShow(() => {
    trace.value += 'a:show;'
  })
  onReachBottom(() => {
    trace.value += 'a:bottom;'
  })
  return { traceA: trace }
}`,
      'composables/usePageB.ts': `import { ref } from 'vue'
import { onShow, onPullDownRefresh, onReachBottom, onPageScroll } from '@dcloudio/uni-app'

export function usePageB() {
  const trace = ref('')
  onShow(() => {
    trace.value += 'b:show;'
  })
  onPullDownRefresh(() => {
    trace.value += 'b:refresh;'
  })
  onReachBottom(() => {
    trace.value += 'b:bottom;'
  })
  onPageScroll((e: { scrollTop: number }) => {
    trace.value += 'b:scroll:' + e.scrollTop + ';'
  })
  return { traceB: trace }
}`,
      'pages/index.vue': `<template>
  <view>{{ traceA }}|{{ traceB }}</view>
</template>
<script setup>
import { usePageA } from '../composables/usePageA'
import { usePageB } from '../composables/usePageB'

const { traceA } = usePageA()
const { traceB } = usePageB()
</script>`
    })

    const build = runCliBuild()
    expect(build.status, build.stdout + build.stderr).toBe(0)

    const pageReg = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
    const page = createWeChatInstance(pageReg.options)

    runWeChatLifecycle(page, 'onLoad', { from: 'home' })
    runWeChatLifecycle(page, 'onShow')
    runWeChatLifecycle(page, 'onPullDownRefresh')
    runWeChatLifecycle(page, 'onReachBottom')
    runWeChatLifecycle(page, 'onPageScroll', { scrollTop: 120 })
    await flushWeChatWatchers()

    expect(page.data.traceA).toBe('a:load:home;a:show;a:bottom;')
    expect(page.data.traceB).toBe('b:show;b:refresh;b:bottom;b:scroll:120;')
  })

  it('单个页面或 composable 回调的提前 return 不会跳过后续回调', async () => {
    await writeSources({
      'composables/useTrace.ts': `import { onShow, ref } from 'vue'
export function useTrace() {
  const trace = ref('')
  onShow(() => { trace.value += 'composable;'; if (trace.value) return; trace.value += 'unreachable;' })
  onShow(() => { trace.value += 'next;' })
  return { trace }
}`,
      'pages/index.vue': `<template><view>{{ text }}|{{ trace }}</view></template>
<script setup>
import { onShow, onMounted, ref } from 'vue'
import { useTrace } from '../composables/useTrace'
const text = ref('')
const skip = ref(true)
onShow(() => { text.value += 'start;' })
onShow(() => { text.value += 'first;'; if (skip.value) return; text.value += 'unreachable;' })
const { trace } = useTrace()
onShow(() => { text.value += 'last;' })
onMounted(() => { if (skip.value) return; text.value += 'unreachable;' })
onMounted(() => { text.value += 'mounted;' })
</script>`
    })
    const build = runCliBuild()
    expect(build.status, build.stdout + build.stderr).toBe(0)
    const { options } = await loadWeChatRegistration(join(root, 'dist'), 'pages/index', 'Page')
    const page = createWeChatInstance(options)
    runWeChatLifecycle(page, 'onLoad')
    runWeChatLifecycle(page, 'onShow')
    runWeChatLifecycle(page, 'onReady')
    await flushWeChatWatchers()
    expect(page.data).toMatchObject({ text: 'start;first;last;mounted;', trace: 'composable;next;' })
  })

  it('页面 composable 支持 onShareAppMessage 与 onShareTimeline，保留返回值语义且多处注册全部执行', async () => {
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/share'] }),
      'composables/useShareBase.ts': `import { ref, onShareAppMessage, onShareTimeline } from 'vue'

export function useShareBase() {
  const log = ref('')
  onShareAppMessage((res: { from?: string }) => {
    log.value += 'base:msg:' + (res?.from || '') + ';'
    return { title: 'base-title', path: '/pages/share?from=base' }
  })
  onShareTimeline(() => {
    log.value += 'base:timeline;'
    return { title: 'timeline-base', query: 'a=1' }
  })
  return { baseLog: log }
}`,
      'composables/useShareTrack.ts': `import { ref } from 'vue'
import { onShareAppMessage, onShareTimeline } from '@dcloudio/uni-app'

export function useShareTrack() {
  const log = ref('')
  onShareAppMessage((res: { from?: string }) => {
    log.value += 'track:msg:' + (res?.from || '') + ';'
  })
  onShareTimeline(() => {
    log.value += 'track:timeline;'
    return { title: 'timeline-override', query: 'b=2' }
  })
  return { trackLog: log }
}`,
      'pages/share.vue': `<template>
  <view>{{ baseLog }}|{{ trackLog }}</view>
</template>
<script setup>
import { useShareBase } from '../composables/useShareBase'
import { useShareTrack } from '../composables/useShareTrack'

const { baseLog } = useShareBase()
const { trackLog } = useShareTrack()
</script>`
    })

    const build = runCliBuild()
    expect(build.status, build.stdout + build.stderr).toBe(0)

    const pageReg = await loadWeChatRegistration(join(root, 'dist'), 'pages/share', 'Page')
    const page = createWeChatInstance(pageReg.options)
    runWeChatLifecycle(page, 'onLoad', {})
    await flushWeChatWatchers()

    const shareMsgResult = runWeChatLifecycle(page, 'onShareAppMessage', { from: 'button' })
    const shareTimelineResult = runWeChatLifecycle(page, 'onShareTimeline')
    await flushWeChatWatchers()

    expect(shareMsgResult).toEqual({ title: 'base-title', path: '/pages/share?from=base' })
    expect(shareTimelineResult).toEqual({ title: 'timeline-override', query: 'b=2' })
    expect(page.data.baseLog).toBe('base:msg:button;base:timeline;')
    expect(page.data.trackLog).toBe('track:msg:button;track:timeline;')
  })

  it.each([
    ['onReachBottom', `import { onReachBottom } from 'vue'\nexport function useCompHook() { onReachBottom(() => {}) }`],
    ['onShareAppMessage', `import { onShareAppMessage } from 'vue'\nexport function useCompHook() { onShareAppMessage(() => ({ title: 'x' })) }`],
    ['onShareTimeline', `import { onShareTimeline } from '@dcloudio/uni-app'\nexport function useCompHook() { onShareTimeline(() => ({ title: 'x' })) }`]
  ])('组件中调用包含 %s 的 composable 会输出含文件与行号的构建诊断', async (hookName, composableCode) => {
    await writeSources({
      'app.json': JSON.stringify({ pages: ['pages/index'] }),
      'composables/useCompHook.ts': composableCode,
      'components/BadCard.vue': `<template><view>bad</view></template>
<script setup>
import { useCompHook } from '../composables/useCompHook'
useCompHook()
</script>`,
      'pages/index.vue': `<template><BadCard /></template>
<script setup>
import BadCard from '../components/BadCard.vue'
</script>`
    })

    const build = runCliBuild()
    const output = build.stdout + build.stderr
    expect(build.status).not.toBe(0)
    expect(output).toContain('BadCard.vue:4')
    expect(output).toContain(hookName)
  })
})
