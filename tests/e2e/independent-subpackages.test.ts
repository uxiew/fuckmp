import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { checkAndRemoveCliProject } from '../helpers/cli-output.js'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createWeChatInstance, dispatchWeChatEvent, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle } from '../helpers/native-wechat.js'
import type { UserConfig } from '@/config/user-config.js'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'fuckmp-independent-')) })
afterEach(() => checkAndRemoveCliProject(root))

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

it('links imported composable utilities from their own directory inside an independent package', async () => {
  const { output, status, log } = await build({
    'feature/offline/pages/entry.vue': `<template><button @tap="tap">{{ out }}</button></template>
<script setup>
import { useCounter } from '../../../composables/use-counter'
const { out, tap } = useCounter()
const fmt = 'page binding'
</script>`,
    'composables/use-counter.ts': `import { ref, computed } from 'vue'
import { fmt, change, value } from './format'
export function useCounter() {
  const count = ref(1)
  const out = computed(() => fmt(count.value, value))
  function tap() { const _fmt = 2; change(); count.value += _fmt }
  return { out, tap }
}`,
    'composables/format.ts': `import { factor } from './factor.json'
export let value = 1
export function change() { value++ }
export const fmt = (count: number, current: number) => count * factor + current`,
    'composables/factor.json': '{"factor":5}'
  })
  expect(status, log).toBe(0)
  const pkg = join(output, independent.root)
  const { options, wxml } = await loadWeChatRegistration(pkg, 'pages/entry', 'Page')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  expect(instance.viewData.out).toBe(6)
  dispatchWeChatEvent(instance, wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData.out).toBe(17)
  const files = await readdir(pkg, { recursive: true })
  expect(files.filter(path => path.startsWith('__fmp_setup/') && path.endsWith('.js'))).toHaveLength(3)
  for (const path of files.filter(path => path.endsWith('.js'))) {
    const file = join(pkg, path)
    for (const [, dependency] of (await readFile(file, 'utf8')).matchAll(/\brequire\(['"]([^'"]+)['"]\)/g)) {
      const target = resolve(dirname(file), dependency!)
      expect(target.startsWith(pkg + sep), `${path}: ${dependency}`).toBe(true)
      expect(await readFile(target, 'utf8')).not.toBe('')
    }
  }
})

it.each([
  ['direct call', 'fmt(1)', 'import { fmt }', '导入的工具函数 fmt'],
  ['namespace call', 'tools.fmt?.(1)', 'import * as tools', '导入值 tools 的成员'],
  ['number method', 'K.toFixed(1)', 'import { K }', '导入值 K 的成员']
])('diagnoses a template %s to a setup utility on the SFC line', async (_, expression, specifier, target) => {
  const { status, log } = await build({
    'pages/index.vue': `<template>
  <view>{{ ${expression} }}</view>
</template>
<script setup>
${specifier} from '../utils/format'
</script>`,
    'utils/format.ts': 'export const fmt = (n: number) => String(n); export const K = 1'
  })
  expect(status, log).toBe(1)
  expect(log).toContain(`pages/index.vue:2: 原生模板不能调用${target}；请在 <script setup> 的 computed 中调用`)
})

it.each([
  ['@tap', 'fmt(3)'],
  ['v-on:tap', 'fmt']
])('diagnoses a template event %s="%s" bound to an imported utility', async (directive, expression) => {
  const { status, log } = await build({
    'pages/index.vue': `<template>
  <button ${directive}="${expression}">Tap</button>
</template>
<script setup>
import { fmt } from '../utils/format'
</script>`,
    'utils/format.ts': 'export const fmt = (n: number) => String(n)'
  })
  expect(status, log).toBe(1)
  expect(log).toContain('pages/index.vue:2: 原生模板事件不能直接绑定导入的工具函数 fmt；请在 <script setup> 中定义本地事件处理函数')
})

it.each([true, false])('diagnoses a missing JSON key at the import line (used: %s)', async used => {
  const { status, log } = await build({
    'pages/index.vue': `<template><view>{{ text }}</view></template>
<script setup>
import conf from '../utils/conf.json'
import { missing as textValue } from '../utils/conf.json'
const text = conf.a + ${used ? 'textValue' : '1'}
</script>`,
    'utils/conf.json': '{"a":7}'
  })
  expect(status, log).toBe(1)
  expect(log).toContain('pages/index.vue:4: setup 导入不能生成原生模块：JSON 模块 ../utils/conf.json 没有命名导出 "missing"')
})

it('snapshots template-only imports into independent page data and event arguments', async () => {
  const page = `<template>
  <view>{{ K }} {{ conf.a }} {{ meta.title }} {{ flag }}</view>
  <button @tap="pick(K, conf.a, meta.title)">{{ picked }}</button>
  <view v-for="K in [1]" :key="K">{{ K }}</view>
</template>
<script setup>
import { K, meta } from '../../../utils/constants'
import conf, { flag } from '../../../utils/conf.json'
let picked = ''
function pick(k, a, title) { picked = k + ':' + a + ':' + title }
</script>`
  const { output, status, log } = await build({
    'feature/offline/pages/entry.vue': page,
    'utils/constants.ts': `const size = 42
export { size as K }
export const meta = { title: 'ready' } as const`,
    'utils/conf.json': '{"a":7,"flag":false}'
  })
  expect(status, log).toBe(0)
  const pkg = join(output, independent.root)
  const { options, wxml, js } = await loadWeChatRegistration(pkg, 'pages/entry', 'Page')
  expect(js).toContain('require("../__fmp_setup/')
  expect(wxml).toContain('{{K}} {{conf.a}} {{meta.title}} {{flag}}')
  expect(wxml).toContain('data-arg0="{{K}}"')
  expect(wxml).toContain('data-arg1="{{conf.a}}"')
  expect(wxml).toContain('data-arg2="{{meta.title}}"')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ K: 42, conf: { a: 7 }, meta: { title: 'ready' }, flag: false })
  expect(instance.viewData.conf).toEqual({ a: 7 })
  expect(instance.viewData.meta).toEqual({ title: 'ready' })
  dispatchWeChatEvent(instance, wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData.picked).toBe('42:7:ready')
  const second = createWeChatInstance(options)
  runWeChatLifecycle(second, 'onLoad')
  await flushWeChatWatchers()
  expect(second.viewData.picked).toBe('')
  expect(await readdir(output)).not.toContain('__fmp_setup')
  for (const path of await readdir(join(pkg, '__fmp_setup'))) {
    const file = join(pkg, '__fmp_setup', path)
    for (const [, dependency] of (await readFile(file, 'utf8')).matchAll(/\brequire\(['"]([^'"]+)['"]\)/g)) {
      const target = resolve(dirname(file), dependency!)
      expect(target.startsWith(pkg + sep)).toBe(true)
      expect(await readFile(target, 'utf8')).not.toBe('')
    }
  }
})

it('keeps static member projections narrow, and keeps whole imports used with dynamic keys or as values', async () => {
  const { output, status, log } = await build({
    'pages/index.vue': [
      '<template>',
      '  <view>{{ T }} {{ N }} {{ S }}</view>',
      '  <view>{{ conf.nested.x }} {{ conf["nested"].items[1].a }} {{ conf.nested.items.length }}</view>',
      '  <view>{{ whole.nested.x }} {{ whole }} {{ dynamic[key] }}</view>',
      '  <view>{{ parent.nested }} {{ parent.nested.x }}</view>',
      '</template>',
      '<script setup>',
      "import { T, N, S } from '../values'",
      "import conf from '../conf.json'",
      "import { default as whole, default as dynamic, default as parent } from '../conf.json'",
      "const key = 'secret'",
      '</script>'
    ].join('\n'),
    'values.ts': "export const T = `tpl`; export const N = (1 + 2) * 3; export const S = 'a' + 'b'",
    'conf.json': JSON.stringify({ nested: { x: 7, extra: false, items: [{ a: 0 }, { a: 8, b: 9 }, { b: 2 }] }, secret: 77 })
  })
  expect(status, log).toBe(0)
  const { options, wxml } = await loadWeChatRegistration(output, 'pages/index', 'Page')
  expect(wxml).toContain('{{conf.nested.x}}')
  expect(wxml).toContain('{{dynamic[key]}}')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  expect(instance.viewData).toMatchObject({ T: 'tpl', N: 9, S: 'ab' })
  expect(instance.viewData.conf).toEqual({ nested: { x: 7, items: [null, { a: 8 }, null] } })
  expect(instance.viewData.parent).toEqual({
    nested: { x: 7, extra: false, items: [{ a: 0 }, { a: 8, b: 9 }, { b: 2 }] }
  })
  expect(instance.viewData.whole).toEqual({ ...instance.viewData.parent, secret: 77 })
  expect(instance.viewData.dynamic).toEqual(instance.viewData.whole)
})

it.each([
  'O.a = 5',
  'O.a++',
  'delete O.a',
  '([O.a] = [5])',
  'O = { a: 5 }',
  'O.list.push(5)',
  "const list = O.list; list['splice'](0, 1)",
  'Object.assign(O, { a: 5 })',
  "Reflect.set(O, 'a', 5)"
])('diagnoses writes to template imports at the script line: %s', async write => {
  const { status, log } = await build({
    'pages/index.vue': `<template>
  <view>{{ O.a }}</view>
</template>
<script setup>
import O from '../utils/value.json'
function mutate() {
  ${write}
}
</script>`,
    'utils/value.json': '{"a":1,"list":[1]}'
  })
  expect(status, log).toBe(1)
  expect(log).toContain('pages/index.vue:7: 不能修改模板读取的导入值 O，否则视图快照不会更新')
})

it.each(['() => 1', 'new Date(0)', '{ nested: () => 1 }', '1 / 0', '`value ${Math.random()}`'])('diagnoses a template import of an unmappable export %s', async initializer => {
  const { status, log } = await build({
    'pages/index.vue': `<template>
  <view>{{ value }}</view>
</template>
<script setup>
import { value } from '../utils/value'
</script>`,
    'utils/value.ts': `export const value = ${initializer}`
  })
  expect(status, log).toBe(1)
  expect(log).toContain('pages/index.vue:2: 原生模板无法读取导入值 value：不能静态确认其可序列化')
})

it('diagnoses imported values in event arguments that cannot be mapped to a native dataset', async () => {
  const { status, log } = await build({
    'pages/index.vue': `<template>
  <button @tap="pick($event, K)">Tap</button>
</template>
<script setup>
import { K } from '../utils/value'
function pick(event, n) {}
</script>`,
    'utils/value.ts': 'export const K = 7'
  })
  expect(status, log).toBe(1)
  expect(log).toContain('pages/index.vue:2: 原生模板无法在此处读取导入值 K')
})

it('links plain exports alongside a statically expanded composable without Vue in the independent package', async () => {
  const { output, status, log } = await build({
    'feature/offline/pages/entry.vue': `<template><button @tap="inc">{{ out }}</button></template>
<script setup>
import { computed } from 'vue'
import { useCounter, format } from '../../../utils/mixed'
const { count, inc } = useCounter()
const out = computed(() => format(count.value))
</script>`,
    'utils/mixed.ts': `import { ref } from 'vue'
import { prefix } from './prefix'
export function useCounter() {
  const count = ref(0)
  function inc() { count.value++ }
  return { count, inc }
}
export function format(n: number) { return prefix + n }`,
    'utils/prefix.ts': "export const prefix = 'count='"
  })
  expect(status, log).toBe(0)
  const pkg = join(output, independent.root)
  const { options, wxml } = await loadWeChatRegistration(pkg, 'pages/entry', 'Page')
  const instance = createWeChatInstance(options)
  runWeChatLifecycle(instance, 'onLoad')
  await flushWeChatWatchers()
  expect(instance.viewData.out).toBe('count=0')
  dispatchWeChatEvent(instance, wxml, 'button', 'tap')
  await flushWeChatWatchers()
  expect(instance.viewData.out).toBe('count=1')
  expect(await readdir(output)).not.toContain('__fmp_setup')
  for (const name of await readdir(join(pkg, '__fmp_setup'))) {
    const js = await readFile(join(pkg, '__fmp_setup', name), 'utf8')
    expect(js).not.toMatch(/\brequire\(["'](?:vue|@vue\/)/)
    expect(js).not.toContain('function useCounter')
  }
})

it('diagnoses Vue dependencies retained by a mixed module after excluding its composables', async () => {
  const { status, log } = await build({
    'pages/index.vue': `<template><view>{{ out }}</view></template>
<script setup>
import { format } from '../utils/mixed'
const out = format()
</script>`,
    'utils/mixed.ts': `import { ref } from 'vue'
export function useCounter() { return { count: ref(0) } }
export function format() { return String(ref(1).value) }`
  })
  expect(status, log).toBe(1)
  expect(log).toMatch(/pages\/index\.vue:3: .*同时导出 composable 和工具.*utils\/mixed\.ts:1.*移到不依赖 Vue 的独立模块/)
})

it('diagnoses a setup utility importing Vue at the dependency line', async () => {
  const { status, log } = await build({
    'pages/index.vue': `<template><view>{{ text }}</view></template>
<script setup>
import { format } from '../utils/format'
const text = format(1)
</script>`,
    'utils/format.ts': `// Uses Vue
import { ref } from 'vue'
export const format = (n: number) => String(ref(n).value)`
  })
  expect(status, log).toBe(1)
  expect(log).toMatch(/pages\/index\.vue:3: .*工具模块不能依赖 Vue \(vue\).*utils\/format\.ts:2/)
})

it('diagnoses a relative barrel that combines Vue components and utilities', async () => {
  const { status, log } = await build({
    'pages/index.vue': `<template><Kid /><view>{{ text }}</view></template>
<script setup>
import { Kid, helper2 } from '../components'
const text = helper2(1)
</script>`,
    'components/index.ts': `export { default as Kid } from './Kid.vue'
export const helper2 = (n: number) => n * 2`,
    'components/Kid.vue': '<template><view>kid</view></template>'
  })
  expect(status, log).toBe(1)
  expect(log).toMatch(/pages\/index\.vue:3: .*不能转出或加载 Vue 组件.*components\/index\.ts:1.*请直接导入 \.vue 组件/)
})

it.each([false, true])('merges subPackages when subpackages has entries: %s', async hasLowercaseEntries => {
  const ordinary = { root: 'ordinary', pages: ['pages/plain'] }
  const subpackages = hasLowercaseEntries ? [ordinary] : []
  const { output, status, log } = await build({
    'feature/offline/pages/entry.vue': '<template><view>Offline</view></template>',
    ...(hasLowercaseEntries && { 'ordinary/pages/plain.vue': '<template><view>Ordinary</view></template>' })
  }, { subpackages, subPackages: [independent] })
  expect(status, log).toBe(0)
  const manifest = JSON.parse(await readFile(join(output, 'app.json'), 'utf8'))
  expect(manifest.pages).toEqual(['pages/index'])
  expect(manifest.subpackages).toEqual([...subpackages, independent])
  expect(manifest).not.toHaveProperty('subPackages')
  expect(await readFile(join(output, 'feature/offline/pages/entry.js'), 'utf8')).toContain("require('../runtime-injection.js')")
})

it('rejects conflicting declarations of the same normalized root across both keys', async () => {
  const { status, log } = await build({}, {
    subpackages: [independent],
    subPackages: [{ ...independent, root: './feature/offline/', independent: false }]
  })
  expect(status, log).toBe(1)
  expect(log).toContain('分包 root "feature/offline" 在 subpackages 和 subPackages 中的配置冲突')
})

it('deduplicates identical declarations across both keys', async () => {
  const { output, status, log } = await build({
    'feature/offline/pages/entry.vue': '<template><view>Offline</view></template>'
  }, { subpackages: [independent], subPackages: [{ ...independent, root: './feature/offline/' }] })
  expect(status, log).toBe(0)
  expect(JSON.parse(await readFile(join(output, 'app.json'), 'utf8')).subpackages).toEqual([independent])
})

it('deduplicates identical declarations in the same key', async () => {
  const { output, status, log } = await build({
    'feature/offline/pages/entry.vue': '<template><view>Offline</view></template>'
  }, { subpackages: [independent, { ...independent, root: './feature/offline/' }] })
  expect(status, log).toBe(0)
  expect(JSON.parse(await readFile(join(output, 'app.json'), 'utf8')).subpackages).toEqual([independent])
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

it('keeps inherited global registrations only in app.json for main and ordinary pages', async () => {
  const usingComponents = { 'g-out': '/components/Out' }
  const page = '<template><g-out /></template>'
  const { output, status, log } = await build({
    'pages/index.vue': page,
    'ordinary/pages/plain.vue': page,
    'components/Out.vue': '<template><view>shared</view></template>'
  }, { subpackages: [{ root: 'ordinary', pages: ['pages/plain'] }], usingComponents })
  expect(status, log).toBe(0)
  expect(JSON.parse(await readFile(join(output, 'app.json'), 'utf8')).usingComponents).toEqual(usingComponents)
  for (const route of ['pages/index', 'ordinary/pages/plain']) {
    const config = JSON.parse(await readFile(join(output, route + '.json'), 'utf8'))
    expect(config.usingComponents ?? {}).not.toHaveProperty('g-out')
    expect(await readFile(join(output, route + '.wxml'), 'utf8')).toContain('<g-out')
  }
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
