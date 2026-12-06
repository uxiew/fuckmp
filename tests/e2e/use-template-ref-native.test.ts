import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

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
import { onMounted, ref, useTemplateRef } from 'vue'
import Child from './Child.vue'
const childRef = useTemplateRef('child')
const status = ref('')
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
  expect(instance.childRef.value).toBe(child)
  expect(instance.data.status).toBe('pong')
  expect(instance.data.childRef).toBeUndefined()
  runWeChatLifecycle(instance, 'detached')
  expect(instance.childRef.value).toBeNull()
})

it('reports unsupported dynamic keys and refs inside v-for with source lines', async () => {
  const { output, result } = await compile({
    'pages/index.vue': `<template>
  <view v-for="i in 2" ref="rows">{{ i }}</view>
  <view :ref="key" />
</template>
<script setup>
import { onMounted, ref, useTemplateRef } from 'vue'
const key = 'rows'
const rows = ref(null)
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
    expect.objectContaining({ line: 2, message: expect.stringContaining('v-for') }),
    expect.objectContaining({ line: 3, message: expect.stringContaining('ref') }),
    expect.objectContaining({ line: 9, message: expect.stringContaining('useTemplateRef') })
  ]))
  const page = createWeChatInstance(options)
  runWeChatLifecycle(page, 'onLoad')
  runWeChatLifecycle(page, 'onReady')
  expect(page.data.status).toBe('fallback')
})
