import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWeChatInstance, dispatchWeChatEvent, loadWeChatRegistration } from '../helpers/native-wechat.js'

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

it('reports inline object props at the expression line in a generic component call', async () => {
  await writeSources({
    'pages/index.vue': `<script setup>import Child from '../components/Child.vue'</script>
<template><Child
  :item="{ id: 42 }"
/></template>`,
    'components/Child.vue': `<script setup lang="ts" generic="T extends { id: number }">defineProps<{ item: T }>()</script>
<template><view>{{ item.id }}</view></template>`
  })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(/pages\/index\.vue:3:.*内联对象字面量.*提取/)
  await expect(access(join(root, 'dist/pages/index.wxml'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([
  ['components/Tree.vue', '<template><view>{{ n }}\n  <Tree v-if="n > 0" :n="n - 1" />\n</view></template>', /components\/Tree\.vue:2:.*隐式递归.*展开为列表/],
  ['components/MyTree.vue', '<template><view>{{ n }}\n  <my-tree v-if="n > 0" :n="n - 1" />\n</view></template>', /components\/MyTree\.vue:2:.*隐式递归.*展开为列表/],
  ['pages/index.vue', '<template><view :class="$style.hot">Hot</view></template>\n<style module>.hot { color: red }</style>', /pages\/index\.vue:2:.*<style module>.*<style scoped>/],
  ['pages/index.vue', '<template><view :class="sheet.hot">Hot</view></template>\n<style module="sheet">.hot { color: red }</style>', /pages\/index\.vue:2:.*<style module>.*<style scoped>/]
] as const)('rejects unsupported native SFC feature in %s', async (path, contents, diagnostic) => {
  await writeSources({ 'pages/index.vue': '<template><view>Home</view></template>', [path]: contents })
  const result = build()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toMatch(diagnostic)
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
