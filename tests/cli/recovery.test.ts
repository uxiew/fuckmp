import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { checkAndRemoveCliProject } from '../helpers/cli-output.js'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

const cli = resolve('dist/cli/index.js')
let root: string

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'fuckmp-cli-recovery-')) })
afterEach(() => checkAndRemoveCliProject(root))

async function writeSources(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, 'src', name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}

it.each([
  ['pages/index.vue', 'pages/index.wxml', (value: string) => `<template><view>${value}</view></template>`],
  ['utils/message.wxs', 'utils/message.wxs', (value: string) => `module.exports = { value: '${value}' };`]
] as const)('dev compiles the final write in a burst to %s', async (source, output, contents) => {
  await writeSources({
    'pages/index.vue': '<wxs module="message" src="../utils/message.wxs" /><template><view>{{ message.value }}</view></template>',
    'utils/message.wxs': "module.exports = { value: 'initial' };",
    [source]: contents('initial')
  })
  const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
  const closed = once(dev, 'close')
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  const artifact = () => readFile(join(root, 'dist', output), 'utf8')
  try {
    await vi.waitFor(() => expect(logs).toMatch(/新文件编译完成:[^\n]*pages\/index\.vue/), { timeout: 5_000 })
    expect(await artifact()).toContain('initial')
    for (const value of ['burst-v1', 'burst-v2', 'burst-v3']) {
      await writeFile(join(root, 'src', source), contents(value))
      if (value !== 'burst-v3') await delay(20)
    }
    await vi.waitFor(async () => expect(await artifact()).toContain('burst-v3'), { timeout: 3_000 })
  } finally {
    dev.kill()
    await closed
  }
}, 15_000)

it.each([
  {
    file: 'helper.ts',
    setup: "import { value } from '../helper'; let text = ''; function tap() { text = value() }",
    contents: (value: string) => `export function value() { return '${value}' }`,
    artifacts: async (output: string) => (await readdir(join(output, '__fmp_setup'))).map(file => join('__fmp_setup', file))
  },
  {
    file: 'composable.ts',
    setup: "import { useText } from '../composable'; const { text, tap } = useText()",
    contents: (value: string) => `import { ref } from 'vue'; export function useText() { const text = ref(''); function tap() { text.value = '${value}' } return { text, tap } }`,
    artifacts: async () => ['pages/index.js']
  }
])('dev compiles the final write in a burst to $file', async ({ file, setup, contents, artifacts }) => {
  await writeSources({
    'pages/index.vue': `<template><button @tap="tap">{{ text }}</button></template><script setup>${setup}</script>`,
    'pages/unrelated.vue': '<template><view>Unrelated</view></template>',
    [file]: contents('initial')
  })
  const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
  const closed = once(dev, 'close')
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  const output = join(root, 'dist')
  const compiled = async () => (await Promise.all((await artifacts(output)).map(path => readFile(join(output, path), 'utf8')))).join('\n')
  try {
    await vi.waitFor(() => {
      expect(logs).toMatch(/新文件编译完成:[^\n]*pages\/index\.vue/)
      expect(logs).toMatch(/新文件编译完成:[^\n]*pages\/unrelated\.vue/)
    }, { timeout: 5_000 })
    await vi.waitFor(async () => {
      await writeFile(join(root, 'src', file), contents('watch-armed'))
      await delay(100)
      expect(await compiled()).toContain('watch-armed')
    }, { timeout: 5_000 })
    const initialLogs = logs.length
    for (const value of ['burst-v1', 'burst-v2', 'burst-v3']) {
      await writeFile(join(root, 'src', file), contents(value))
      if (value !== 'burst-v3') await delay(20)
    }
    await vi.waitFor(async () => expect(await compiled()).toContain('burst-v3'), { timeout: 3_000 })
    const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    dispatchWeChatEvent(instance, wxml, 'button', 'tap')
    await flushWeChatWatchers()
    expect(instance.viewData.text).toBe('burst-v3')
    expect(logs.slice(initialLogs)).not.toContain('pages/unrelated.vue')
  } finally {
    dev.kill()
    await closed
  }
}, 15_000)

it.each([
  {
    file: 'composable.ts',
    setup: "import { useText } from '../composable'; const { text, tap } = useText()",
    broken: "import { ref } from 'vue'; export function useText( {",
    fixed: "import { ref } from 'vue'; export function useText() { const text = ref(''); function tap() { text.value = 'recovered' } return { text, tap } }"
  },
  {
    file: 'helper.ts',
    setup: "import { value } from '../helper'; let text = ''; function tap() { text = value() }",
    broken: 'export function value( {',
    fixed: "export function value() { return 'recovered' }"
  },
  {
    file: 'data.json',
    setup: "import { message } from '../data.json'; let text = ''; function tap() { text = message }",
    broken: '{"other":"recovered"}',
    fixed: '{"message":"recovered"}'
  },
  {
    file: 'utils/new/helper.ts',
    setup: "import { value } from '../utils/new/helper'; let text = ''; function tap() { text = value() }",
    fixed: "export function value() { return 'recovered' }"
  },
  {
    file: 'composables/useText.ts',
    setup: "import { useText } from '../composables/useText.js'; const { text, tap } = useText()",
    fixed: "import { ref } from 'vue'; export function useText() { const text = ref(''); function tap() { text.value = 'recovered' } return { text, tap } }"
  },
  {
    file: 'utils/nested/index.ts',
    setup: "import { value } from '../utils/helper'; let text = ''; function tap() { text = value() }",
    dependencies: { 'utils/helper.ts': "export { value } from './nested'" },
    fixed: "export function value() { return 'recovered' }"
  },
  {
    file: 'data/missing.json',
    setup: "import { message } from '../data/missing.json'; let text = ''; function tap() { text = message }",
    fixed: '{"message":"recovered"}'
  }
])('dev recovers a startup failure after editing only $file', async ({ file, setup, broken, fixed, dependencies }) => {
  await writeSources({
    'pages/index.vue': `<template><button @tap="tap">{{ text }}</button></template><script setup>${setup}</script>`,
    'pages/unrelated.vue': '<template><view>Unrelated</view></template>',
    ...dependencies,
    ...(broken === undefined ? {} : { [file]: broken })
  })
  const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
  const closed = once(dev, 'close')
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  try {
    await vi.waitFor(() => expect(logs).toMatch(/新文件编译失败:[^\n]*pages\/index\.vue/), { timeout: 5_000 })
    await vi.waitFor(() => expect(logs).toMatch(/新文件编译完成:[^\n]*pages\/unrelated\.vue/), { timeout: 5_000 })
    const initialLogs = logs.length
    await writeSources({ [file]: fixed })
    await vi.waitFor(() => expect(logs).toContain('setup 模块引用方重新编译完成:'), { timeout: 5_000 })
    const output = join(root, 'dist')
    const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    dispatchWeChatEvent(instance, wxml, 'button', 'tap')
    await flushWeChatWatchers()
    expect(instance.viewData.text).toBe('recovered')
    expect(wxml).toMatch(/\{\{\s*text\s*\}\}/)
    expect(JSON.parse(await readFile(join(output, 'app.json'), 'utf8')).pages.sort()).toEqual(['pages/index', 'pages/unrelated'])
    expect(logs.slice(initialLogs)).not.toContain('pages/unrelated.vue')
  } finally {
    dev.kill()
    await closed
  }
}, 15_000)

it.each([
  ['build', 'subpackages', 'subPackages'], ['dev', 'subpackages', 'subPackages'],
  ['build', 'subpackages', 'subpackages'], ['dev', 'subPackages', 'subPackages']
] as const)('%s rejects conflicting subpackage roots (%s / %s) before compiling pages', async (command, first, second) => {
  const primary = { root: 'feature/offline', pages: ['pages/entry'], independent: true }
  const conflict = { root: './feature/offline/', pages: ['pages/other'], independent: false }
  const app = first === second ? { [first]: [primary, conflict] } : { [first]: [primary], [second]: [conflict] }
  await writeSources({
    'pages/index.vue': '<template><view>Home</view></template>',
    'vue3mp.config.json': JSON.stringify({ app })
  })
  const result = spawnSync(process.execPath, [cli, command, '--app-id', 'touristappid'], {
    cwd: root, encoding: 'utf8', timeout: 5_000
  })
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(1)
  const finalError = result.stderr.trim().split('\n').filter(line => line.includes('[ERROR]')).at(-1)
  const location = first === second ? first : `${first} 和 ${second}`
  expect(finalError).toContain(`分包 root "feature/offline" 在 ${location} 中的配置冲突`)
  expect(finalError).toContain('pages')
  expect(finalError).toContain('independent')
  expect(result.stdout + result.stderr).not.toMatch(/(?:文件编译失败|编译文件):[^\n]*pages\/index\.vue/)
})
