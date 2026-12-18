import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function compile(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fuckmp-template-ref-'))
  dirs.push(root)
  const input = join(root, 'src')
  const output = join(root, 'dist')
  for (const [file, content] of Object.entries(files)) {
    const path = join(input, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'test-app-id' }).compile()
  expect(result.errors).toEqual([])
  return { output, result }
}

it.each(['ref(null)', 'ref()'])('resolves plain (%s) and Vue 3.5 refs after rendering and before nextTick', async initializer => {
  const { output, result } = await compile({
    'pages/index.vue': `<template>
  <view id="kept" class="control" ref="target">Plain</view>
  <view v-if="show" ref="modern">Modern</view>
  <button id="toggle" @tap="toggle">Toggle</button>
</template>
<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef as useRef } from 'vue'
const target = ${initializer}
const modernRef = useRef<unknown>('modern')
const show = ref(true)
const status = ref('')
onMounted(() => { status.value = target.value && modernRef.value ? 'mounted' : 'missing' })
async function toggle() {
  show.value = !show.value
  await nextTick()
  status.value = modernRef.value ? 'present' : 'absent'
}
</script>`
  })
  const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(wxml).toContain('id="kept"')
  expect(wxml).toContain('control')
  expect(wxml).not.toMatch(/\bref="/)
  const markers = wxml.match(/fmp-template-ref-\d+/g)!
  expect(markers).toHaveLength(2)
  expect(js).not.toContain('useRef(')
  expect(result.warnings).not.toEqual(expect.arrayContaining([
    expect.objectContaining({ message: expect.stringContaining('模板 ref 降级') })
  ]))

  const page = createWeChatInstance(options)
  const queryFactory = vi.fn(() => {
    const requests: string[] = []
    const query = {
      select(selector: string) {
        return { boundingClientRect() { requests.push(selector); return query } }
      },
      exec(callback: (results: Array<object | null>) => void) {
        setImmediate(() => callback(requests.map(selector =>
          selector === '.' + markers[0] || page.viewData.show ? { width: 40 } : null
        )))
      }
    }
    return query
  })
  Object.assign(page, { createSelectorQuery: queryFactory })
  runWeChatLifecycle(page, 'onLoad')
  expect(page.target.value).toBeNull()
  expect(page.modernRef.value).toBeNull()
  await runWeChatLifecycle(page, 'onReady')
  expect(page.data.status).toBe('mounted')
  expect(page.target.value.selector).toBe('.' + markers[0])
  expect(page.target.value.query()).toBeDefined()
  const firstModern = page.modernRef.value
  await dispatchWeChatEvent(page, wxml, '#toggle', 'tap')
  expect(page.modernRef.value).toBeNull()
  expect(page.data.status).toBe('absent')
  await dispatchWeChatEvent(page, wxml, '#toggle', 'tap')
  expect(page.modernRef.value.selector).toBe('.' + markers[1])
  expect(page.modernRef.value).not.toBe(firstModern)
  expect(page.data.status).toBe('present')
  expect(page.viewData.modernRef).toBeUndefined()
  expect(page.viewData.target).toBeFalsy()
  runWeChatLifecycle(page, 'onUnload')
  expect(page.target.value).toBeNull()
  expect(page.modernRef.value).toBeNull()
})

it('exposes the native child instance in component onMounted without serializing it', async () => {
  const { output } = await compile({
    'pages/index.vue': '<template><Outer /></template><script setup>import Outer from "../components/Outer.vue"</script>',
    'components/Child.vue': '<template><view>Child</view></template>',
    'components/Outer.vue': `<template><Child class="authored" :class="{ active: status }" ref="child" /></template>
<script setup>
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import Child from './Child.vue'
const childRef = useTemplateRef('child')
const status = ref('')
const derived = computed(() => childRef.value?.ping() ?? 'none')
const calls = ref(0)
watch(childRef, () => { calls.value++ })
onMounted(() => { status.value = childRef.value?.ping() || 'missing' })
</script>`
  })
  const { options, wxml } = await loadWeChatRegistration(output, 'components/Outer', 'Component')
  const tag = wxml.match(/<child\b[^>]*>/)![0]
  const marker = tag.match(/\sclass="(fmp-template-ref-\d+)"/)![1]
  expect(tag).toMatch(/fmp-attrs-class="[^"]*authored[^"]*active/)
  expect(tag.match(/fmp-attrs-class="[^"]*"/)?.[0]).not.toContain(marker)
  const instance = createWeChatInstance(options)
  const child = { ping: () => 'pong' }
  Object.assign(instance, { selectComponent: vi.fn(selector => selector === '.' + marker ? child : null) })
  runWeChatLifecycle(instance, 'attached')
  expect(instance.childRef.value).toBeNull()
  await runWeChatLifecycle(instance, 'ready')
  await flushWeChatWatchers()
  expect(instance.childRef.value).toBe(child)
  expect(instance.data.status).toBe('pong')
  expect(instance.derived.value).toBe('pong')
  expect(instance.data.calls).toBe(1)
  expect(instance.data.childRef).toBeUndefined()
  runWeChatLifecycle(instance, 'detached')
  expect(instance.childRef.value).toBeNull()
})

it('reports unsupported dynamic keys and function refs with source lines', async () => {
  const { output, result } = await compile({
    'pages/index.vue': `<template>
  <view v-for="i in 2" :ref="capture">{{ i }}</view>
  <view :ref="key" />
</template>
<script setup>
import { onMounted, ref, useTemplateRef } from 'vue'
const key = 'rows'
const rows = ref(null)
function capture() {}
const dynamic = useTemplateRef(String(key))
const status = ref('')
onMounted(() => { status.value = dynamic.value === null ? 'fallback' : 'unexpected' })
</script>`
  })
  const { options, wxml, js } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(wxml).not.toMatch(/\bref="/)
  expect(wxml).not.toContain('fmp-template-ref-')
  expect(js).not.toMatch(/^\s*const dynamic = useTemplateRef\(/m)
  expect(result.warnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ line: 2, message: expect.stringContaining('函数 ref') }),
    expect.objectContaining({ line: 3, message: expect.stringContaining('ref') }),
    expect.objectContaining({ line: 10, message: expect.stringContaining('useTemplateRef') })
  ]))
  const page = createWeChatInstance(options)
  runWeChatLifecycle(page, 'onLoad')
  runWeChatLifecycle(page, 'onReady')
  expect(page.data.status).toBe('fallback')
})

it.each([true, false])('warns at the conflicting template ref when the loop comes first: %s', async loopFirst => {
  const nodes = ['<view v-for="i in 2" ref="rows" />', '<view ref="rows" />']
  const { result } = await compile({
    'pages/index.vue': `<template>
${(loopFirst ? nodes : nodes.reverse()).join('\n')}
</template>
<script setup>
import { useTemplateRef } from 'vue'
const rows = useTemplateRef('rows')
</script>`
  })
  expect(result.warnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ line: 3, message: expect.stringContaining('同名 ref "rows" 同时用于 v-for 内外') })
  ]))
})

it.each(['Page', 'Component'] as const)('refreshes ordered nested v-for template refs in a %s host', async kind => {
  const host = kind === 'Page' ? 'pages/index' : 'components/Outer'
  const { output } = await compile({
    'pages/index.vue': '<template><Outer /></template><script setup>import Outer from "../components/Outer.vue"</script>',
    'components/Child.vue': '<template><view>Child</view></template>',
    [host + '.vue']: `<template>
  <view v-for="(row, i) in rows" :key="row.id">
    <template v-for="(visible, j) in row.items">
      <view v-if="visible" ref="elements">{{ j }}</view>
      <Child v-if="visible" ref="children" />
    </template>
  </view>
</template>
<script setup>
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import Child from '../components/Child.vue'
const rows = ref([{ id: 'a', items: [true, false, true] }, { id: 'b', items: [true] }])
const elements = ref(null)
const childRefs = useTemplateRef('children')
const count = computed(() => childRefs.value?.length ?? 0)
const calls = ref(0)
watch(childRefs, () => { calls.value++ }, { flush: 'sync' })
async function change() {
  rows.value = [rows.value[1], { id: 'a', items: [false, false, true] }]
  await nextTick()
}
</script>`
  })
  const { options, wxml } = await loadWeChatRegistration(output, host, kind)
  expect(wxml).toContain('data-fmp-ref-index="{{i}}-{{j}}"')
  expect(wxml).toContain('wx:if="{{visible}}"')
  const [first, second] = [{}, {}]
  const third = {}
  const instance = createWeChatInstance(options)
  Object.assign(instance, {
    selectAllComponents: vi.fn(() => instance.viewData.rows[0].id === 'a' ? [first, second, third] : [third, second]),
    createSelectorQuery() {
      const query = {
        select: vi.fn(),
        selectAll: () => ({ fields: vi.fn() }),
        exec: (callback: Function) => callback([
          (instance.viewData.rows[0].id === 'a' ? ['0-0', '0-2', '1-0'] : ['0-0', '1-2'])
            .map(fmpRefIndex => ({ dataset: { fmpRefIndex } }))
        ])
      }
      return query
    }
  })
  runWeChatLifecycle(instance, kind === 'Page' ? 'onLoad' : 'attached')
  expect(instance.childRefs.value).toBeNull()
  await runWeChatLifecycle(instance, kind === 'Page' ? 'onReady' : 'ready')
  expect(instance.childRefs.value).toEqual([first, second, third])
  expect(instance.data.calls).toBe(1)
  expect(instance.count.value).toBe(3)
  await instance.change()
  expect(instance.childRefs.value).toEqual([third, second])
  expect(instance.count.value).toBe(2)
  expect(instance.data.calls).toBe(2)
  expect(instance.elements.value.map((handle: { selector: string }) => handle.selector))
    .toEqual(['.fmp-template-ref-1-row-0-0', '.fmp-template-ref-1-row-1-2'])
})

it('excludes each cross-package loading instance from a v-for ref until its replacement is available', async () => {
  const { output } = await compile({
    'app.json': JSON.stringify({ subpackages: [{ root: 'other', pages: ['pages/index'] }] }),
    'vue3mp.config.json': JSON.stringify({ crossPackagePlaceholder: 'components/Loading.vue' }),
    'components/Loading.vue': '<template><view>Loading</view></template>',
    'other/pages/index.vue': '<template><view /></template>',
    'other/components/Card.vue': '<template><view>Ready</view></template><script setup>function ping() { return "ready" } defineExpose({ ping })</script>',
    'pages/index.vue': `<template><Card v-for="i in 2" ref="cards" :key="i" /></template>
<script setup>
import { useTemplateRef } from 'vue'
import Card from '../other/components/Card.vue'
const cards = useTemplateRef('cards')
</script>`
  })
  const modules = new Map()
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page', modules)
  const { options: childOptions } = await loadWeChatRegistration(output, 'other/components/Card', 'Component', modules)
  const page = createWeChatInstance(options)
  const loading = { is: 'components/Loading' }
  const child = createWeChatInstance(childOptions)
  const marker = wxml.match(/data-fmp-ref-marker="([^"]+)"/)![1]
  const handler = wxml.match(/bind:fmprefready="([^"]+)"/)![1]
  Object.assign(child, { is: 'other/components/Card', dataset: { fmpRefRoute: 'other/components/Card' } })
  runWeChatLifecycle(child, 'attached')
  const exposed = childOptions.export.call(child)
  const second = { is: 'other/components/Card' }
  let available = [loading, loading]
  Object.assign(page, { selectAllComponents: () => available })
  runWeChatLifecycle(page, 'onLoad')
  await runWeChatLifecycle(page, 'onReady')
  expect(page.cards.value).toEqual([])
  const ready = () => page[handler]({ currentTarget: { dataset: { fmpRefMarker: marker } } })
  available = [loading, second]
  await ready()
  expect(page.cards.value).toEqual([second])
  available = [exposed, second]
  await ready()
  expect(page.cards.value).toEqual([exposed, second])
  const previous = page.cards.value
  await ready()
  expect(page.cards.value).toBe(previous)
})
