import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import {
  createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, linkWeChatRelations,
  loadWeChatRegistration, runWeChatLifecycle, setWeChatProperties
} from '../helpers/native-wechat.js'

const fixture = fileURLToPath(new URL('../fixtures/fuckmp-ui', import.meta.url))

describe('installed Vue SFC packages', () => {
  let root: string
  let input: string
  let output: string
  let compiler: Vue3MiniprogramCompiler
  const read = (file: string) => readFile(join(output, file), 'utf8')

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'fmp-sfc-'))
    input = join(root, 'src')
    output = join(root, 'out')
    await cp(fixture, join(root, 'node_modules/fuckmp-ui'), { recursive: true })
    compiler = new Vue3MiniprogramCompiler({ input, output, appId: 'test-app-id' })
  })

  afterEach(async () => rm(root, { recursive: true, force: true }))

  async function source(path: string, content: string): Promise<string> {
    const file = join(input, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
    return file
  }

  it('links a single native component and inlines stateless SFCs in Page and Component consumers', async () => {
    await source('pages/home/index.vue', `
<template><view>
  <NButton type="primary" round @click="pick"><template #icon><text>icon</text></template>Press</NButton>
  <NSpace v-for="gap in gaps" :key="gap" :gap="gap" vertical class="outer">
    <template #leading><text>{{ gap }}</text></template>
    <text class="n-space-marker" @click="pick">Page slot</text>
  </NSpace>
  <NativeSpace>Native content</NativeSpace><InlineLabel value="forced inline" />
</view></template>
<script setup lang="ts">
import { NButton, NSpace } from 'fuckmp-ui'
import NativeSpace from 'fuckmp-ui/native-space'
import InlineLabel from 'fuckmp-ui/inline-label'
const gaps = [4, 8]
function pick() {}
</script>
<style scoped>.n-space-marker { color: red; }</style>`)
    await source('components/widget.vue', `
<template><view><DirectButton @click="clicked">Component button</DirectButton>
  <n-space :gap="props.gap">Component slot</n-space>
</view></template>
<script setup lang="ts">
import DirectButton from 'fuckmp-ui/button'
import { NSpace } from 'fuckmp-ui'
const props = defineProps<{ gap: number }>()
function clicked() {}
</script>`)
    await source('pages/other.vue', `<template><NButton /></template>
<script setup lang="ts">import { NButton } from 'fuckmp-ui'</script>`)

    const result = await compiler.compile()
    expect(result.errors).toEqual([])
    const home = JSON.parse(await read('pages/home/index.json'))
    const widget = JSON.parse(await read('components/widget.json'))
    const other = JSON.parse(await read('pages/other.json'))
    const button = home.usingComponents['n-button']
    expect(button).toMatch(/^\.\.\/\.\.\/__fmp_packages\/[a-f\d]+-nbutton$/)
    expect(widget.usingComponents).toEqual({ 'direct-button': button.replace('../', '') })
    expect(other.usingComponents).toEqual({ 'n-button': button.replace('../', '') })
    expect(home.usingComponents).not.toHaveProperty('n-space')
    expect(home.usingComponents).not.toHaveProperty('inline-label')
    expect(home.usingComponents['native-space']).toMatch(/-nativespace$/)
    expect((await readdir(join(output, '__fmp_packages'))).sort()).toEqual(
      [home.usingComponents['native-space'], button].flatMap(path =>
        ['js', 'json', 'wxml', 'wxss'].map(ext => path.split('/').at(-1) + '.' + ext)).sort()
    )
    const base = button.replace('../../', '')
    expect(JSON.parse(await read(base + '.json')).component).toBe(true)
    const nativeTemplate = await read(base + '.wxml')
    expect(nativeTemplate).toContain('bind:tap="handleClick"')
    expect(nativeTemplate).toContain('<slot name="icon"')
    expect(nativeTemplate).toMatch(/<slot(?:\s|>)/)
    const { options, js } = await loadWeChatRegistration(output, base, 'Component')
    expect(js).not.toMatch(/require\(['"]vue['"]/)
    expect(Object.keys(options.properties)).toEqual(['type', 'size', 'round', 'disabled', 'loading'])
    expect(options.properties.size?.value).toBe('medium')
    const buttonInstance = createWeChatInstance(options, { type: 'primary' })
    buttonInstance.handleClick()
    expect(buttonInstance.triggerEvent.mock.calls).toEqual([['click', 'primary']])
    const disabled = createWeChatInstance(options, { type: 'primary', disabled: true })
    const loading = createWeChatInstance(options, { type: 'primary', loading: true })
    disabled.handleClick()
    loading.handleClick()
    expect(disabled.triggerEvent).not.toHaveBeenCalled()
    expect(loading.triggerEvent).not.toHaveBeenCalled()
    const wxml = await read('pages/home/index.wxml')
    const css = await read('pages/home/index.wxss')
    expect(wxml).toMatch(/bind:click="_fmpUiEvent\d+"/)
    expect(wxml).toContain('slot="icon"')
    expect(wxml).toContain('wx:for="{{gaps}}"')
    expect(wxml).toContain('{{gap}}')
    expect(wxml).toContain('bind:tap="pick"')
    expect(wxml).toContain("{{('forced inline')}}")
    expect(wxml).toContain('fmpWxmlLiterals.s0')
    expect(wxml).not.toContain('&quot;')
    const scope = /fmp-sfc-[a-f0-9]+/.exec(css)?.[0]
    expect(scope).toBeDefined()
    expect(css).toContain(`.n-space.${scope}`)
    expect(css).not.toMatch(/>\s*\*/)
    expect(wxml).toContain(`class="n-space-marker ${scope}"`)
    expect(wxml).toMatch(/<text bind:tap="pick" class="n-space-marker fmp-scope-[a-z0-9]+">Page slot<\/text>/)
    const widgetWxml = await read('components/widget.wxml')
    expect(widgetWxml).toContain('Default leading')
    expect(widgetWxml).toContain('Component slot')
    expect(widgetWxml).toContain('(gap)')
    expect(widgetWxml).not.toContain('<n-space')
    expect(await read('components/widget.wxss')).toContain(`.n-space.${scope}`)
  })

  it('rejects an explicit inline mode if a call site needs a native instance', async () => {
    await source('pages/index.vue', `<template><InlineLabel ref="label" /></template>
<script setup lang="ts">import InlineLabel from 'fuckmp-ui/inline-label'</script>`)
    const result = await compiler.compile()
    expect(result.errors.map(error => error.message)).toEqual([expect.stringContaining('cannot inline')])
  })

  it('inlines standalone prop defaults and constant styles without a binding helper', async () => {
    await writeFile(join(root, 'node_modules/fuckmp-ui/src/InlineLabel.vue'), `
<template fmp-mode="inline"><view :style="{ gap: gap + 'px' }">{{ label }}</view></template>
<script setup lang="ts">
withDefaults(defineProps<{ gap?: number; label?: string }>(), { gap: 4, label: 'Default' })
</script>`)
    await source('pages/index.vue', `<template><InlineLabel /></template>
<script setup lang="ts">import InlineLabel from 'fuckmp-ui/inline-label'</script>`)
    const result = await compiler.compile()
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    const wxml = await read('pages/index.wxml')
    expect(wxml).toContain('style="gap: 4px;"')
    expect(wxml).toContain("'Default'")
    expect(wxml).not.toContain('fmpBindings')
  })

  it('locates a dropped inline listener on a package component', async () => {
    await source('pages/index.vue', `<template>
  <NButton @touchstart="n++" />
</template>
<script setup lang="ts">
import { ref } from 'vue'
import { NButton } from 'fuckmp-ui'
const n = ref(0)
</script>`)
    const result = await compiler.compile()
    expect(result.errors).toEqual([])
    expect(result.warnings).toContainEqual(expect.objectContaining({
      line: 2, message: expect.stringContaining('<NButton> 的 @touchstart')
    }))
    expect(await read('pages/index.wxml')).not.toContain('touchstart')
  })

  it('combines package assets, attrs, inline SFCs, and native relations in a Page and Component', async () => {
    const pkg = join(root, 'node_modules/fuckmp-ui/src')
    const naive = new URL('../fixtures/naive-group/components/', import.meta.url)
    for (const name of ['NCheckboxGroup', 'NCheckbox', 'NInput']) {
      await cp(new URL(name + '.vue', naive), join(pkg, name + '.vue'))
    }
    const assets = join(pkg, '../assets')
    await mkdir(assets, { recursive: true })
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>'
    await writeFile(join(assets, 'mark.svg'), svg)
    const font = Buffer.from([0x77, 0x4f, 0x46, 0x32])
    await writeFile(join(assets, 'fixture.woff2'), font)
    const ttf = Buffer.alloc(64 * 1024 + 1, 0x41)
    await writeFile(join(assets, 'fixture.ttf'), ttf)
    await writeFile(join(assets, 'flags.wxs'), "var flags = require('./values.wxs'); module.exports = flags;")
    await writeFile(join(assets, 'values.wxs'), 'module.exports = { ready: true };')
    const buttonSource = join(pkg, 'NButton.vue')
    await writeFile(buttonSource, (await readFile(buttonSource, 'utf8'))
      .replace('<template>', '<template>\n  <wxs module="flags" src="../assets/flags.wxs" />')
      .replace('<button class="n-button"', '<button class="n-button" style="color: red;"')
      .replace('<text>{{ props.type }}', '<image src="../assets/mark.svg" /><text>{{ flags.ready }} {{ props.type }}')
      .replace('<slot name="icon" />', '<slot name="icon" label="icon" />')
      .replace('<style scoped>', '<style scoped>\n@font-face { font-family: fixture; src: url("../assets/fixture.woff2"), url("../assets/fixture.ttf"), url("https://example.com/font.ttf"); }'))
    const spaceSource = join(pkg, 'NSpace.vue')
    await writeFile(spaceSource, (await readFile(spaceSource, 'utf8'))
      .replace('<slot />', '<image src="../assets/mark.svg" /><slot />')
      .replace('display: flex;', 'display: flex; background-image: url(../assets/mark.svg?v=1#mark);'))

    const body = `
<template><NSpace gap="8" class="outer-space">
  <NButton class="consumer" :class="{ active: visible }" :style="{ paddingLeft: 6 }" id="test-button">
    <template #icon="{ label }"><text>{{ label }}</text></template>Press
  </NButton>
  <NCheckboxGroup v-model:value="checked">
    <NCheckbox v-for="value in values" v-if="visible" :key="value" :value="value" :label="value" />
    <NCheckboxGroup v-model:value="nested"><NCheckbox value="a" label="nested" /></NCheckboxGroup>
  </NCheckboxGroup>
  <NInput v-for="(row, index) in rows" :key="row.id" v-model:value="rows[index].label" />
</NSpace></template>
<script setup lang="ts">
import { ref } from 'vue'
import { NButton, NSpace, NCheckboxGroup, NCheckbox, NInput } from 'fuckmp-ui'
const checked = ref(['a'])
const nested = ref<string[]>([])
const visible = ref(true)
const values = ['a', 'b']
const rows = ref([{ id: 0, label: 'zero' }, { id: 1, label: 'one' }])
</script>`
    await source('pages/index.vue', body.replace('Press</NButton>', 'Page</NButton>'))
    await source('components/widget.vue', body.replace('Press</NButton>', 'Component</NButton>'))
    await source('pages/inline.vue', `<template><NSpace><text>inline</text></NSpace></template>
<script setup lang="ts">import { NSpace } from 'fuckmp-ui'</script>`)
    await source('pages/plain.vue', '<template><view><text>inline</text></view></template>')

    vi.useFakeTimers({ toFake: ['Date'] })
    const result = await compiler.compile().finally(() => vi.useRealTimers())
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([expect.objectContaining({
      file: buttonSource, message: expect.stringContaining('WXSS 内联资源超过 64 KiB：../assets/fixture.ttf')
    })])
    expect(await read('pages/inline.js')).toBe(await read('pages/plain.js'))

    const runtime = new Map<string, { exports: unknown }>()
    const loadNative = (path: string) => loadWeChatRegistration(output, path, 'Component', runtime)
    const mount = (options: Parameters<typeof createWeChatInstance>[0], props?: Record<string, unknown>) => {
      const instance = createWeChatInstance(options, props)
      runWeChatLifecycle(instance, 'attached')
      return instance
    }
    for (const [path, kind] of [['pages/index', 'Page'], ['components/widget', 'Component']] as const) {
      const { usingComponents } = JSON.parse(await read(path + '.json'))
      expect(Object.keys(usingComponents).sort()).toEqual(['n-button', 'n-checkbox', 'n-checkbox-group', 'n-input'])
      const nativePath = (tag: string) => relative(output, resolve(output, dirname(path), usingComponents[tag]))
      const base = nativePath('n-button')
      const button = await loadNative(base)
      const group = await loadNative(nativePath('n-checkbox-group'))
      const checkbox = await loadNative(nativePath('n-checkbox'))
      const input = await loadNative(nativePath('n-input'))
      const consumer = await loadWeChatRegistration(output, path, kind, runtime)
      expect(consumer.wxml).toContain("fmp-attrs-class=\"{{'consumer' + ' ' + (visible ? 'active' : '')}}\"")
      expect(consumer.wxml).toContain('fmp-attrs-style="padding-left: 6px;"')
      expect(consumer.wxml).toContain('fmp-attr-x6964="test-button"')
      expect(consumer.wxml).toMatch(/slot="icon"><text>{{[^}]*'icon'[^}]*}}<\/text>/)
      expect(consumer.wxml).toMatch(/<n-checkbox[^>]*wx:for="{{values}}"/)
      expect(button.options.externalClasses).toEqual(['fmp-attrs-class'])
      expect(button.wxml).toMatch(/class="[^"]*\bn-button\b[^"]*\bfmp-attrs-class fmp-scope-[a-z0-9]+"/)
      expect(button.wxml).toContain('style="color: red;{{fmpAttrsStyle}}"')
      expect(button.wxml).toContain('id="{{fmpAttrX6964}}"')
      expect(await read(path + '.wxss')).toContain(`url("data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}#mark")`)
      expect(consumer.wxml).toMatch(/src="\/__fmp_packages\/assets\/[^"]+-mark\.svg"/)

      const assetPath = (ref: string) => join(dirname(base), ref)
      const src = (file: string) => button.wxml.match(new RegExp('src="([^"]+-' + file + ')"'))?.[1] ?? ''
      expect(await read(assetPath(src('mark\\.svg')))).toContain('<rect')
      expect(button.wxml).toMatch(/<wxs\b[^>]*src="[^"]+-flags\.wxs"/)
      const wxs = assetPath(src('flags\\.wxs'))
      const dependency = (await read(wxs)).match(/require\('([^']+-values\.wxs)'\)/)?.[1] ?? ''
      expect(await read(join(dirname(wxs), dependency))).toContain('ready: true')
      const buttonStyles = await read(base + '.wxss')
      expect(buttonStyles).toContain(`url("data:font/woff2;base64,${font.toString('base64')}")`)
      expect(buttonStyles).toContain(`url("data:font/ttf;base64,${ttf.toString('base64')}")`)
      expect(buttonStyles).toContain('url("https://example.com/font.ttf")')

      const parent = createWeChatInstance(consumer.options)
      runWeChatLifecycle(parent, kind === 'Page' ? 'onLoad' : 'attached')
      const owner = mount(group.options, { value: parent.data.checked })
      const inner = mount(group.options, { value: parent.data.nested })
      const items = ['a', 'b', 'a'].map(value => mount(checkbox.options, { value, label: value }))
      const links = items.map((item, i) => linkWeChatRelations(item, i < 2 ? [owner] : [inner, owner]))
      expect(items.map(item => item.data.checked)).toEqual([true, false, false])
      dispatchWeChatEvent(items[1]!, checkbox.wxml, '.n-checkbox', 'tap')
      await flushWeChatWatchers()
      expect(owner.triggerEvent).toHaveBeenLastCalledWith('update:value', ['a', 'b'])
      dispatchWeChatEvent(parent, consumer.wxml, 'n-checkbox-group', 'update:value', ['a', 'b'])
      expect(parent.data.checked).toEqual(['a', 'b'])
      setWeChatProperties(owner, { value: ['b'] })
      setWeChatProperties(inner, { value: ['a'] })
      expect(items.map(item => item.data.checked)).toEqual([false, true, true])
      links[2]!()
      runWeChatLifecycle(items[2], 'detached')
      expect(items[2]!.data).toMatchObject({ checked: false, group: null })

      const field = mount(input.options, { value: 'one' })
      dispatchWeChatEvent(field, input.wxml, '.n-input', 'input', { value: 'edited' })
      expect(field.triggerEvent).toHaveBeenLastCalledWith('update:value', 'edited')
      dispatchWeChatEvent(parent, consumer.wxml, 'n-input', 'update:value', 'edited', { index: 1 })
      expect(parent.data.rows).toEqual([{ id: 0, label: 'zero' }, { id: 1, label: 'edited' }])
    }

    for (const file of await readdir(output, { recursive: true })) {
      if (!/\.(?:js|wxml|wxss|wxs)$/.test(file)) continue
      const content = await read(file)
      if (file.endsWith('.js')) {
        expect(() => new Script(content), file).not.toThrow()
        expect(content, file).not.toMatch(/\bfor\s*\([^;)]*\bin\b/)
      }
      if (file.endsWith('.wxss')) expect(content, file).not.toMatch(/(?:^|[\s>+~,])\*(?=[\s>+~,.#:{[])/m)
      if (file.endsWith('.wxml')) {
        for (const binding of content.matchAll(/\{\{[\s\S]*?}}/g)) expect(binding[0], file).not.toMatch(/&quot;|\\/)
      }
      const modules = file.endsWith('.wxs') ? [content] : [...content.matchAll(/<wxs\b[^>]*>([\s\S]*?)<\/wxs>/g)].map(match => match[1]!)
      for (const code of modules) {
        for (const string of code.matchAll(/(["'])(?:\\.|(?!\1)[^\\\r\n])*\1/g)) expect(string[0], file).not.toContain('\\')
        expect(code, file).not.toMatch(/\bfor\s*\([^;)]*\bin\b/)
      }
    }
  })

  it('compiles a native package dependency closure in single-file mode', async () => {
    await writeFile(join(root, 'node_modules/fuckmp-ui/src/NativeSpace.vue'), `
<template fmp-mode="native"><view><NButton /></view></template>
<script setup lang="ts">import NButton from './NButton.vue'</script>`)
    const page = await source('pages/index.vue', `<template><NativeSpace /></template>
<script setup lang="ts">import NativeSpace from 'fuckmp-ui/native-space'</script>`)
    await compiler.compileFile(page)
    const config = JSON.parse(await read('pages/index.json'))
    const space = config.usingComponents['native-space'].replace('../', '')
    const nested = JSON.parse(await read(space + '.json'))
    const button = nested.usingComponents['n-button']
    expect(button).toMatch(/^\.\/[a-f\d]+-nbutton$/)
    expect(await read(join(dirname(space), button + '.js'))).toContain('Component(')
  })

  it('does not bypass package exports to compile a private SFC', async () => {
    await source('pages/index.vue', `<template><PrivateButton /></template>
<script setup lang="ts">import PrivateButton from 'fuckmp-ui/src/NButton.vue'</script>`)
    const result = await compiler.compile()
    expect(result.errors.map(error => error.message)).toEqual([expect.stringContaining('does not export Vue SFC binding')])
  })
})
