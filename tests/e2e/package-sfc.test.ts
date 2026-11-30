import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createWeChatInstance, loadWeChatRegistration } from '../helpers/native-wechat.js'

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
    expect(wxml).toContain('bind:click="pick"')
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
    expect(wxml).toMatch(/<text bind:tap="pick" class="n-space-marker" data-v-[\w]+>Page slot<\/text>/)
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
