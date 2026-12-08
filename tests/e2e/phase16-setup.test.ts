import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { checkAndRemoveCliProject } from '../helpers/cli-output.js'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'node-html-parser'
import { afterEach, expect, it } from 'vitest'
import {
  createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers,
  loadWeChatRegistration, runWeChatLifecycle, setWeChatProperties
} from '../helpers/native-wechat.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => checkAndRemoveCliProject(dir)))
})

async function build(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fuckmp-setup-'))
  dirs.push(root)
  const src = join(root, 'src')
  const output = join(root, 'dist')
  for (const [relative, contents] of Object.entries(files)) {
    const file = join(src, relative)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
  const cli = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'build',
    '--input', src, '--output', output, '--app-id', 'touristappid'
  ], { encoding: 'utf8', timeout: 10_000 })
  expect(cli.error).toBeUndefined()
  return { output, status: cli.status, log: cli.stdout + cli.stderr }
}

it.each([
  'const msg = await Promise.resolve("async-ready")',
  'for await (const n of []) { console.log(n) }'
])('rejects top-level async setup with the original SFC line: %s', async statement => {
  const { status, log } = await build({
    'pages/index.vue': `<template><view>{{ msg }}</view></template>
<script setup>
${statement}
</script>`
  })
  expect(status).toBe(1)
  expect(log).toMatch(/pages\/index\.vue:3:.*顶层 await.*onLoad/)
})

it('publishes customRef only on trigger and keeps closures per native page', async () => {
  const { output, status, log } = await build({
    'pages/index.vue': `<template><view>
  <button id="advance" @tap="advance">{{ state }}:{{ doubled }}:{{ watched }}</button>
  <button id="publish" @tap="publish">publish</button>
</view></template>
<script setup lang="ts">
import { customRef as makeRef, computed, ref, watch } from 'vue'
const step = ref(1)
const watched = ref(-1)
const state = makeRef<number>((track, trigger) => {
  let value = 0
  return {
    get() { track(); return value },
    set(next) {
      if (next === -1) trigger()
      else value = next + step.value
    }
  }
})
const doubled = computed(() => state.value * 2)
watch(state, next => { watched.value = next }, { immediate: true })
function advance() { state.value = state.value }
async function publish() { await Promise.resolve(); state.value = -1 }
</script>`
  })
  expect(status, log).toBe(0)
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const a = createWeChatInstance(page.options)
  const b = createWeChatInstance(page.options)
  runWeChatLifecycle(a, 'onLoad')
  runWeChatLifecycle(b, 'onLoad')
  await flushWeChatWatchers()
  expect(a.viewData).toMatchObject({ state: 0, doubled: 0, watched: 0 })
  dispatchWeChatEvent(a, page.wxml, '#advance', 'tap')
  await flushWeChatWatchers()
  expect(a.state.value).toBe(1)
  expect(a.viewData).toMatchObject({ state: 0, doubled: 0, watched: 0 })
  await dispatchWeChatEvent(a, page.wxml, '#publish', 'tap')
  await flushWeChatWatchers()
  expect(a.viewData).toMatchObject({ state: 1, doubled: 2, watched: 1 })
  expect(b.viewData).toMatchObject({ state: 0, doubled: 0, watched: 0 })
})

it('runs default and named model modifiers and transforms through generated Page and Component handlers', async () => {
  const { output, status, log } = await build({
    'pages/index.vue': `<template><Child v-model.capitalize="message" v-model:display-name.suffix="name" /></template>
<script setup>
import { ref } from 'vue'
import Child from '../components/Child.vue'
const message = ref('ready')
const name = ref('initial')
</script>`,
    'components/Child.vue': `<template><view>
  <button @tap="change">{{ value }} {{ display }} {{ flags.capitalize }}</button>
  <input v-model="display" />
</view></template>
<script setup lang="ts">
const [value, flags] = defineModel<string>({
  get(value) { return '[' + value + ']' },
  set(value) { return flags.capitalize ? value.toUpperCase() : value }
})
const [display, flags2] = defineModel<string>('displayName', {
  set: value => flags2.suffix ? value + '!' : value
})
function change() { value.value = value.value.slice(1, -1) + ' hello' }
</script>`
  })
  expect(status, log).toBe(0)
  const page = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const child = await loadWeChatRegistration(output, 'components/Child', 'Component')
  const host = createWeChatInstance(page.options)
  runWeChatLifecycle(host, 'onLoad')
  await flushWeChatWatchers()
  const tag = parse(page.wxml).querySelector('child')!
  const read = (attr: string) => host.viewData[tag.getAttribute(attr)!.slice(2, -2)]
  const props = {
    modelValue: read('model-value'), modelModifiers: read('model-modifiers'),
    displayName: read('display-name'), displayNameModifiers: read('display-name-modifiers')
  }
  expect(props).toEqual({
    modelValue: 'ready', modelModifiers: { capitalize: true },
    displayName: 'initial', displayNameModifiers: { suffix: true }
  })
  const component = createWeChatInstance(child.options, props)
  component.triggerEvent.mockImplementation((event, payload) => {
    dispatchWeChatEvent(host, page.wxml, 'child', event, payload)
  })
  runWeChatLifecycle(component, 'attached')
  await flushWeChatWatchers()
  const readChild = () => parse(child.wxml).querySelector('button')!.text
    .replace(/{{\s*([\w.]+)\s*}}/g, (_, path: string) =>
      String(path.split('.').reduce((data, prop) => data?.[prop], component.viewData)))
  expect(readChild()).toBe('[ready] initial true')
  dispatchWeChatEvent(component, child.wxml, 'button', 'tap')
  dispatchWeChatEvent(component, child.wxml, 'input', 'input', { value: 'next' })
  await flushWeChatWatchers()
  expect(host.viewData).toMatchObject({ message: 'READY HELLO', name: 'next!' })
  setWeChatProperties(component, { modelValue: read('model-value'), displayName: read('display-name') })
  await flushWeChatWatchers()
  expect(readChild()).toBe('[READY HELLO] next! true')
})
