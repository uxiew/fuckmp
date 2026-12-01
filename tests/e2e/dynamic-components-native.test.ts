import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

it('compiles a computed SFC selector into native branches and switches without missing imports', async () => {
  const { result, output } = await compile(`<template>
  <button id="switch" @tap="toggle">Switch</button>
  <component :is="active" :label="label" @pick="receive">slot content</component>
</template>
<script setup>
import { computed, ref } from 'vue'
import Alpha from '../components/Alpha.vue'
import Beta from '../components/Beta.vue'
const alternate = ref(false)
const active = computed(() => alternate.value ? Beta : Alpha)
const label = ref('hello')
const picked = ref('')
function toggle() { alternate.value = !alternate.value }
function receive(payload) { picked.value = payload }
</script>`)
  expect(result.errors).toEqual([])
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(options)
  expect(() => runWeChatLifecycle(instance, 'onLoad')).not.toThrow()
  expect(wxml).not.toMatch(/<component\b|\s:is=/)
  expect(wxml).toMatch(/<beta\b[^>]*label="{{label}}"[^>]*bind:pick=/)
  expect(wxml).toMatch(/<alpha\b[^>]*label="{{label}}"[^>]*bind:pick=/)
  expect(wxml.match(/slot content/g)).toHaveLength(2)
  expect((await loadWeChatRegistration(output, 'components/Alpha', 'Component')).wxml).toContain('Alpha')
  expect(matchingBranch(wxml, instance.data)).toBe('alpha')
  dispatchWeChatEvent(instance, wxml, '#switch', 'tap')
  expect(matchingBranch(wxml, instance.data)).toBe('beta')
  dispatchWeChatEvent(instance, wxml, 'beta', 'pick', 'from beta')
  expect(instance.data.picked).toBe('from beta')
  dispatchWeChatEvent(instance, wxml, '#switch', 'tap')
  expect(matchingBranch(wxml, instance.data)).toBe('alpha')
  expect(JSON.parse(await readFile(join(output, 'pages/index.json'), 'utf8')).usingComponents)
    .toEqual({ alpha: '../components/Alpha', beta: '../components/Beta' })
})

it('switches a shallowRef containing SFC identities and supports an empty branch', async () => {
  const { result, output } = await compile(`<template>
  <button id="switch" @tap="toggle" />
  <button id="clear" @tap="clear" />
  <component :is="active" />
</template>
<script setup lang="ts">
import { shallowRef as makeRef } from 'vue'
import Alpha from '../components/Alpha.vue'
import Beta from '../components/Beta.vue'
const active = makeRef<typeof Alpha | typeof Beta | null>(Alpha)
function toggle() { active.value = active.value === Alpha ? Beta : Alpha }
function clear() { active.value = null }
</script>`)
  expect(result.errors).toEqual([])
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  expect(matchingBranch(wxml, instance.data)).toBe('alpha')
  dispatchWeChatEvent(instance, wxml, '#switch', 'tap')
  expect(matchingBranch(wxml, instance.data)).toBe('beta')
  dispatchWeChatEvent(instance, wxml, '#clear', 'tap')
  expect(matchingBranch(wxml, instance.data)).toBeUndefined()
})

it('includes candidates assigned by a native inline event', async () => {
  const { result, output } = await compile(`<template>
  <button id="switch" @tap="active = Beta" />
  <component :is="active" />
</template>
<script setup>
import { shallowRef } from 'vue'
import Alpha from '../components/Alpha.vue'
import Beta from '../components/Beta.vue'
const active = shallowRef(Alpha)
</script>`)
  expect(result.errors).toEqual([])
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  expect(matchingBranch(wxml, instance.data)).toBe('alpha')
  dispatchWeChatEvent(instance, wxml, '#switch', 'tap')
  expect(matchingBranch(wxml, instance.data)).toBe('beta')
})

it('can select an inline SFC or a registered native component without a Vue runtime', async () => {
  const { result, output } = await compile(`<template>
  <component :is="chooseInline ? InlineLabel : 'native-widget'" />
</template>
<script setup>
import InlineLabel from '../components/InlineLabel.vue'
const chooseInline = true
</script>`, {
    'components/InlineLabel.vue': '<template fmp-mode="inline"><text>Inline branch</text></template>',
    'vue3mp.config.json': JSON.stringify({ pages: { 'pages/index': { usingComponents: { 'native-widget': '../native/widget' } } } }),
    'native/widget.json': '{"component":true}',
    'native/widget.wxml': '<view>Native branch</view>',
    'native/widget.js': 'Component({})'
  })
  expect(result.errors).toEqual([])
  const { wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(wxml).toContain('<text>Inline branch</text>')
  expect(wxml).toContain('<native-widget')
  expect(JSON.parse(await readFile(join(output, 'pages/index.json'), 'utf8')).usingComponents)
    .toEqual({ 'native-widget': '../native/widget' })
})

it('lowers an immutable SFC lookup table selected by a computed ref', async () => {
  const { result, output } = await compile(`<template>
  <button id="switch" @tap="toggle" />
  <component :is="active" />
</template>
<script setup>
import { computed, ref } from 'vue'
import Alpha from '../components/Alpha.vue'
import Beta from '../components/Beta.vue'
const names = { Alpha, other: Beta }
const name = ref('Alpha')
const active = computed(() => names[name.value])
function toggle() { name.value = 'other' }
</script>`)
  expect(result.errors).toEqual([])
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  expect(matchingBranch(wxml, instance.data)).toBe('alpha')
  dispatchWeChatEvent(instance, wxml, '#switch', 'tap')
  expect(matchingBranch(wxml, instance.data)).toBe('beta')
})

it('composes inline choices with Vue conditions, keyed loops, native tags and static aliases', async () => {
  const { result, output } = await compile(`<template>
  <component v-if="visible" v-for="row in rows" :key="row.id" :is="row.on ? Alpha : Beta" :label="row.id" />
  <component v-else :is="visible ? 'view' : 'text'">fallback</component>
  <Component is="alpha" label="static" />
</template>
<script setup>
import Alpha from '../components/Alpha.vue'
import Beta from '../components/Beta.vue'
const visible = true
const rows = [{ id: 'first', on: true }]
</script>`)
  expect(result.errors).toEqual([])
  const { wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(wxml).toMatch(/<block wx:if="{{visible}}"><block wx:for="{{rows}}" wx:for-item="row"[^>]+wx:key="id">/)
  expect(wxml).toContain("(row.on ? '__fmp_component:Alpha' : '__fmp_component:Beta') === '__fmp_component:Alpha'")
  expect(wxml).toContain('<alpha label="{{row.id}}"')
  expect(wxml).toContain('<beta label="{{row.id}}"')
  expect(wxml).toMatch(/<block wx:else><block wx:if=[^>]+><view>fallback<\/view><\/block><block wx:elif=[^>]+><text>fallback/)
  expect(wxml).toContain('<alpha label="static"')
  expect(wxml).not.toMatch(/<component\b|\s:is=|\skey=/i)
})

it.each([
  ['runtime factory', ':is="choose()"', 'function choose() { return Alpha }', '无法静态确定'],
  ['unresolved name', 'is="missing-widget"', '', '找不到原生候选 missing-widget'],
  ['dynamic key', ':is="Alpha" :key="id"', 'const id = 1', '动态 :key'],
  ['template ref', ':is="Alpha" ref="target"', '', '模板 ref'],
  ['selector spread', ':is="Alpha" v-bind="attributes"', 'const attributes = {}', '覆盖 is'],
  ['non-native test', ':is="choose() ? Alpha : Beta"', 'function choose() { return true }', '无法转换为 WXML'],
  ['stripped component in branch test', ':is="Alpha.name ? Beta : null"', '', '当作运行时对象'],
  ['escaped component object', ':is="Alpha"', 'function inspect() { return Alpha.name }', '当作运行时对象']
])('diagnoses %s at the SFC tag and does not emit a broken page', async (_kind, attrs, setup, diagnostic) => {
  const { result, input, output } = await compile(`<!-- lead -->

<template>
  <view>
    <component ${attrs} />
  </view>
</template>
<script setup>
import Alpha from '../components/Alpha.vue'
import Beta from '../components/Beta.vue'
${setup}
</script>`)
  expect(result.errors).toEqual([expect.objectContaining({
    file: join(input, 'pages/index.vue'), line: 5, message: expect.stringContaining(diagnostic)
  })])
  await expect(readFile(join(output, 'pages/index.wxml'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects KeepAlive instead of silently changing instance lifecycle', async () => {
  const { result } = await compile(`<template>
  <KeepAlive>
    <component is="view" />
  </KeepAlive>
</template>`)
  expect(result.errors).toEqual([expect.objectContaining({ line: 3, message: expect.stringContaining('KeepAlive') })])
})

function matchingBranch(wxml: string, data: Record<string, unknown>): string | undefined {
  return [...wxml.matchAll(/<block wx:(?:if|elif)="{{active === '([^']+)'}}">\s*<(alpha|beta)\b/g)]
    .find(([, value]) => data.active === value)?.[2]
}

async function compile(page: string, additional: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fmp-dynamic-'))
  dirs.push(root)
  const input = join(root, 'src')
  const output = join(root, 'dist')
  const files = {
    'app.json': JSON.stringify({ pages: ['pages/index'] }),
    'pages/index.vue': page,
    ...Object.fromEntries(['Alpha', 'Beta'].map(name => [`components/${name}.vue`, `<template><view>${name}<slot /></view></template>
<script setup>
defineProps({ label: String })
defineEmits(['pick'])
</script>`])),
    ...additional
  }
  for (const [file, source] of Object.entries(files)) {
    const path = join(input, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, source)
  }
  const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' }).compile()
  return { result, input, output }
}
