import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, runWeChatLifecycle } from '../helpers/native-wechat.js'
import type { UserConfig } from '@/config/user-config.js'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'fuckmp-independent-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const independent = { root: 'feature/offline', name: 'offline', pages: ['pages/entry'], independent: true }

async function build(files: Record<string, string>, app: UserConfig['app'] = { subpackages: [independent] }) {
  const input = join(root, 'src')
  const output = join(root, 'dist')
  for (const [path, contents] of Object.entries({
    'pages/index.vue': '<template><view>Home</view></template>',
    'vue3mp.config.json': JSON.stringify({ app }),
    ...files
  })) {
    const file = join(input, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
  const cli = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/cli/index.ts', 'build', '--input', input, '--output', output, '--app-id', 'touristappid'
  ], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 })
  expect(cli.error).toBeUndefined()
  return { output, status: cli.status, log: cli.stdout + cli.stderr }
}

it('cold-loads an independent page and component with only package-local JS and WXS links', async () => {
  const page = `<wxs module="fmt" src="../../shared.wxs" />
<template><button @tap="tap">{{ out }} {{ fmt.format(1) }}</button><Kid /></template>
<script setup>
import { ref } from 'vue'
import { format } from '../../../utils/format'
import Kid from '../components/Kid.vue'
const out = ref(format(1))
function tap() { out.value = format(2) }
</script>`
  const ordinary = { root: 'ordinary', name: 'normal', pages: ['pages/plain'], independent: false }
  const { output, status, log } = await build({
    'feature/offline/pages/entry.vue': page,
    'feature/offline/components/Kid.vue': `<template><view v-if="list.includes('ok')">{{ text }}</view></template>
<script setup>
import { format } from '../../../utils/format'
const list = ['ok']
const text = format(3)
</script>`,
    'feature/shared.wxs': "var leaf = require('./value.wxs'); module.exports = { format: leaf.format };",
    'feature/value.wxs': 'module.exports = { format: function (n) { return n + 1; } };',
    'ordinary/pages/plain.vue': `<template><view>{{ out }}</view></template>
<script setup>
import { format } from '../../utils/format'
const out = format(4)
</script>`,
    'utils/format.ts': 'import conf from "./factor.json"; export const format = (n: number) => "sub-" + n * conf.factor',
    'utils/factor.json': '{"factor":5}'
  }, { subPackages: [{ ...independent, root: './feature/offline/' }, ordinary] })
  expect(status, log).toBe(0)
  const manifest = JSON.parse(await readFile(join(output, 'app.json'), 'utf8'))
  expect(manifest.pages).toEqual(['pages/index'])
  expect(manifest.subpackages).toEqual([independent, ordinary])
  expect(manifest).not.toHaveProperty('subPackages')
  const pkg = join(output, independent.root)
  const pageEntry = join(pkg, 'pages/entry.js')
  const kidEntry = join(pkg, 'components/Kid.js')
  expect(await readFile(join(output, 'ordinary/pages/plain.js'), 'utf8')).toContain("require('../../runtime-injection.js')")
  expect(await readFile(join(output, 'ordinary/pages/plain.js'), 'utf8')).toContain('require("../../__fmp_setup/')
  expect(await readFile(join(pkg, 'pages/entry.json'), 'utf8')).toContain('../components/Kid')
  expect(await readFile(join(pkg, 'components/Kid.wxml'), 'utf8')).toContain('<wxs src="../helpers.wxs" module="wxsH" />')
  expect(await readFile(join(pkg, 'pages/entry.wxml'), 'utf8')).toContain('src="../__fmp_wxs/')
  for (const path of await readdir(pkg, { recursive: true })) {
    if (!/\.(?:js|wxml|wxs)$/.test(path)) continue
    const file = join(pkg, path)
    const code = await readFile(file, 'utf8')
    for (const match of code.matchAll(/\brequire\(['"]([^'"]+)['"]\)|<wxs\b[^>]*?\bsrc=['"]([^'"]+)['"]/g)) {
      const dependency = match[1] ?? match[2]!
      const target = resolve(dirname(file), dependency)
      expect(target.startsWith(pkg + sep), `${path}: ${dependency}`).toBe(true)
      expect(await readFile(target, 'utf8')).not.toBe('')
    }
  }

  for (const [file, registration, expected] of [[pageEntry, 'Page', 'sub-5'], [kidEntry, 'Component', 'sub-15']] as const) {
    let options: Parameters<typeof createWeChatInstance>[0] | undefined
    runInNewContext(await readFile(file, 'utf8'), {
      [registration]: (value: Parameters<typeof createWeChatInstance>[0]) => { options = value },
      require: createRequire(file)
    })
    const instance = createWeChatInstance(options!)
    runWeChatLifecycle(instance, registration === 'Page' ? 'onLoad' : 'attached')
    await flushWeChatWatchers()
    if (registration === 'Page') {
      expect(instance.viewData.out).toBe(expected)
      dispatchWeChatEvent(instance, await readFile(join(pkg, 'pages/entry.wxml'), 'utf8'), 'button', 'tap')
      await flushWeChatWatchers()
      expect(instance.viewData.out).toBe('sub-10')
    } else {
      expect(instance.viewData.text).toBe(expected)
    }
  }
})

it('diagnoses an independent page using a native component outside its package at the tag', async () => {
  const { status, log } = await build({
    'feature/offline/pages/entry.vue': `<template>
  <Shared />
</template>
<script setup>
import Shared from '../../../components/Shared.vue'
</script>`,
    'components/Shared.vue': '<template><view>shared</view></template>'
  })
  expect(status, log).toBe(1)
  expect(log).toMatch(/feature\/offline\/pages\/entry\.vue:2: 独立分包 feature\/offline 不能引用包外组件 <shared>/)
})

it('shows the registered global component path instead of the tag-derived path', async () => {
  const { status, log } = await build({
    'feature/offline/pages/entry.vue': '<template>\n  <g-out />\n</template>',
    'components/Out.vue': '<template><view>shared</view></template>'
  }, { subpackages: [{ ...independent, root: 'feature/offline/' }], usingComponents: { 'g-out': '/components/Out' } })
  expect(status, log).toBe(1)
  expect(log).toContain('entry.vue:2: 独立分包 feature/offline 不能引用包外组件 <g-out> (/components/Out)')
})

it('suggests using a normal package or copying sources for npm native components', async () => {
  const { status, log } = await build({
    'feature/offline/pages/entry.vue': `<template>
  <Shared />
</template>
<script setup>
import Shared from 'shared-widget'
</script>`,
    'node_modules/shared-widget/package.json': JSON.stringify({ name: 'shared-widget', main: './Shared.vue' }),
    'node_modules/shared-widget/Shared.vue': '<template fmp-mode="native"><view>shared</view></template>'
  })
  expect(status, log).toBe(1)
  expect(log).toMatch(/entry\.vue:2: 独立分包 feature\/offline 不能引用包外组件 <shared> \([^)]*__fmp_packages\/[^)]+\)；请改用普通分包，或将组件源码及其依赖复制到该分包/)
})
