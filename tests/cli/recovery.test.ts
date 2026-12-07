import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'

const cli = resolve('dist/cli/index.js')
let root: string

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'fuckmp-cli-recovery-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function writeSources(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, 'src', name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}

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
  }
])('dev recovers a startup failure after editing only $file', async ({ file, setup, broken, fixed }) => {
  await writeSources({
    'pages/index.vue': `<template><button @tap="tap">{{ text }}</button></template><script setup>${setup}</script>`,
    [file]: broken
  })
  const dev = spawn(process.execPath, [cli, 'dev', '--app-id', 'touristappid'], { cwd: root })
  const closed = once(dev, 'close')
  let logs = ''
  dev.stdout.on('data', data => { logs += data })
  dev.stderr.on('data', data => { logs += data })
  try {
    await vi.waitFor(() => expect(logs).toMatch(/新文件编译失败:[^\n]*pages\/index\.vue/), { timeout: 5_000 })
    await writeFile(join(root, 'src', file), fixed)
    await vi.waitFor(() => expect(logs).toContain('setup 模块引用方重新编译完成:'), { timeout: 5_000 })
    const output = join(root, 'dist')
    const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
    const instance = createWeChatInstance(options)
    runWeChatLifecycle(instance, 'onLoad')
    dispatchWeChatEvent(instance, wxml, 'button', 'tap')
    await flushWeChatWatchers()
    expect(instance.viewData.text).toBe('recovered')
    expect(wxml).toMatch(/\{\{\s*text\s*\}\}/)
    expect(JSON.parse(await readFile(join(output, 'app.json'), 'utf8')).pages).toEqual(['pages/index'])
  } finally {
    dev.kill()
    await closed
  }
}, 15_000)

it.each(['build', 'dev'])('%s shows the subpackage conflict in its final error and exits 1', async command => {
  await writeSources({
    'pages/index.vue': '<template><view>Home</view></template>',
    'vue3mp.config.json': JSON.stringify({
      app: {
        subpackages: [{ root: 'feature/offline', pages: ['pages/entry'], independent: true }],
        subPackages: [{ root: './feature/offline/', pages: ['pages/other'], independent: false }]
      }
    })
  })
  const result = spawnSync(process.execPath, [cli, command, '--app-id', 'touristappid'], {
    cwd: root, encoding: 'utf8', timeout: 5_000
  })
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(1)
  const finalError = result.stderr.trim().split('\n').filter(line => line.includes('[ERROR]')).at(-1)
  expect(finalError).toContain('分包 root "feature/offline" 在 subpackages 和 subPackages 中的配置冲突')
  expect(finalError).toContain('pages')
  expect(finalError).toContain('independent')
})
