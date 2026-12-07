import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

const cli = resolve('dist/cli/index.js')
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'fuckmp-native-dx-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function writeSources(files: Record<string, string>) {
  for (const [name, contents] of Object.entries(files)) {
    const path = join(root, 'src', name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents)
  }
}

function build() {
  return spawnSync(process.execPath, [cli, 'build', '--app-id', 'touristappid'], {
    cwd: root, encoding: 'utf8', timeout: 10_000
  })
}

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
    'components/Child.vue': '<template><view /></template>'
  })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(/pages\/index\.vue:3:.*无法静态提取内联对象.*computed/)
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

it('compiles default and named CSS modules in WXSS, templates and useCssModule()', async () => {
  await writeSources({
    'pages/index.vue': `<script setup lang="ts">
import { useCssModule as css } from 'vue'
const sheet = css('theme')
const own = css()
const dynamicKey = 'hot'
function choose() { return [own[dynamicKey], sheet.cool] }
</script>
<template>
  <view :class="$style.hot">{{ $style.hot }}</view>
  <view :class='theme["cool"]'>{{ sheet.cool }}</view>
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

it('warns only in dev for invalid emit payloads and still dispatches the original payload', async () => {
  await writeSources({
    'pages/index.vue': '<template><view>Home</view></template>',
    'valid.ts': 'export const isValid = (n: number) => n > 0',
    'components/Child.vue': `<script setup lang="ts">
import { isValid } from '../valid'
const emit = defineEmits({
  choose: (n: number) => n > 0,
  imported: isValid,
  unchecked: null
})
function send(n: number) { emit('choose', n) }
function other() { emit('imported', -1); emit('unchecked', -1) }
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
  } finally {
    warn.mockRestore()
    dev.kill()
    await closed
  }
}, 15_000)
