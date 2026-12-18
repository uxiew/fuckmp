import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'

const roots: string[] = []
const page = 'pages/index.vue'
const moduleTag = '<wxs module="fmt" src="../utils/fmt.wxs" />'
const view = '<template><view>{{ fmt.format(12) }}</view></template>'

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function project(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'fmp-wxs-'))
  roots.push(root)
  for (const [name, source] of Object.entries(files)) {
    const file = join(root, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, source)
  }
  const input = join(root, 'src')
  const output = join(root, 'out')
  const result = await new Vue3MiniprogramCompiler({ input, output }).compile()
  return { result, input, output }
}

it('rewrites npm imports and transitive requires once across two WXML entry points', async () => {
  const source = '<script setup>import fmt from "fmp-wxs-fixture/index.wxs"</script>\n' + view
  const { result, output } = await project({
    'src/pages/index.vue': source,
    'src/pages/nested/index.vue': source,
    'node_modules/fmp-wxs-fixture/package.json': '{"name":"fmp-wxs-fixture"}',
    'node_modules/fmp-wxs-fixture/index.wxs': `// require('./not-code.wxs')
var value = require('./lib/dep.wxs')
module.exports = value`,
    'node_modules/fmp-wxs-fixture/lib/dep.wxs': "module.exports = { format: function (n) { return n + 1 } }"
  })
  expect(result.errors).toEqual([])
  const dir = join(output, '__fmp_packages/assets')
  const assets = await readdir(dir)
  expect(assets).toHaveLength(2)
  const entry = assets.find(name => name.endsWith('-index.wxs'))!
  const dependency = assets.find(name => name.endsWith('-dep.wxs'))!
  const code = await readFile(join(dir, entry), 'utf8')
  expect(code).toContain(`require('./${dependency}')`)
  expect(code).toContain(`require('./${dependency}');\nmodule.exports = value;`)
  expect(code).toContain("// require('./not-code.wxs')")
  for (const [name, prefix] of [['index', '..'], ['nested/index', '../..']]) {
    const wxml = await readFile(join(output, 'pages', name + '.wxml'), 'utf8')
    expect(wxml).toContain(`src="${prefix}/__fmp_packages/assets/${entry}"`)
  }
})

it('extracts lang=wxs before Vue parses regular and setup scripts and keeps raw markup-like code', async () => {
  const { result, output } = await project({
    ['src/' + page]: `<script>export default {}</script>
<script lang='wxs' module='fmt'>
module.exports = { toString: function (n) { return n<20 ? '<view>' : n } }
</script>
<script setup>const unused = 1</script>
${view.replace('fmt.format', 'fmt.toString')}`
  })
  expect(result.errors).toEqual([])
  const wxml = await readFile(join(output, 'pages/index.wxml'), 'utf8')
  expect(wxml).toContain("n<20 ? '<view>' : n")
  expect(wxml).toContain('{{fmt.toString(12)}}')
  expect(wxml).not.toContain('wxsH')
})

it.each([
  ['self-reference', "require('./fmt.wxs')", '', 'fmt.wxs', 1, 'utils/fmt.wxs → utils/fmt.wxs'],
  ['indirect cycle', "require('./dep.wxs')", "\nrequire('@/utils/fmt.wxs')", 'dep.wxs', 2, 'utils/fmt.wxs → utils/dep.wxs → utils/fmt.wxs']
])('reports the WXS require that closes a %s before copying any module', async (_kind, entry, dependency, file, line, cycle) => {
  const { result, input, output } = await project({
    ['src/' + page]: moduleTag + '\n' + view,
    'src/utils/fmt.wxs': entry,
    'src/utils/dep.wxs': dependency
  })
  expect(result.errors).toEqual([expect.objectContaining({
    file: join(input, 'utils', file), line, message: expect.stringContaining('不支持循环 require：' + cycle)
  })])
  await expect(readFile(join(output, 'utils/fmt.wxs'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('allows a WXS dependency shared by multiple branches of the same graph', async () => {
  const { result, output } = await project({
    ['src/' + page]: moduleTag + '\n' + view,
    'src/utils/fmt.wxs': "var left = require('./left.wxs'); module.exports = require('./right.wxs')",
    'src/utils/left.wxs': "module.exports = require('./dep.wxs')",
    'src/utils/right.wxs': "module.exports = require('./dep.wxs')",
    'src/utils/dep.wxs': 'module.exports = { format: function (n) { return n } }'
  })
  expect(result.errors).toEqual([])
  expect((await readdir(join(output, 'utils'))).sort()).toEqual(['dep.wxs', 'fmt.wxs', 'left.wxs', 'right.wxs'])
})

it.each([
  ['let', 'let value = 1'],
  ['const', 'const value = 1'],
  ['arrow', 'var fn = () => 1'],
  ['template literal', 'var value = `hello`'],
  ['destructuring', 'var [value] = items'],
  ['class', 'class Format {}'],
  ['for…in', 'for (var prop in obj) {}'],
  ['non-WXS require', "require('./bad.js')"],
  ['missing require', "require('./missing.wxs')"],
  ['dynamic require', 'require(path)'],
  ['regular expression literal', 'var pattern = /a/g', 'getRegExp()'],
  ['Date constructor', 'var date = new Date()', 'getDate()'],
  ['try/catch', 'try { var x = 1 } catch (error) {}', '不支持 try/catch']
])('locates %s in the dependency file, not the importing SFC', async (_kind, bad, message) => {
  const { result, input } = await project({
    ['src/' + page]: moduleTag + '\n' + view,
    'src/utils/fmt.wxs': "module.exports = require('./dep.wxs')",
    'src/utils/dep.wxs': '// next line fails\n' + bad,
    'src/utils/bad.js': 'module.exports = {}'
  })
  expect(result.errors).toEqual([expect.objectContaining({
    file: join(input, 'utils/dep.wxs'), line: 2, message: expect.stringContaining(message ?? 'WXS:')
  })])
})

it.each([
  ['duplicate', '<wxs module="fmt">var x = 1</wxs>\n<wxs module="fmt">var x = 2</wxs>\n' + view, 2, '重复声明'],
  ['reserved name', '<wxs module="fmpBindings2">var x = 1</wxs>\n' + view, 1, '保留名'],
  ['invalid name', '<wxs module="$fmt">var x = 1</wxs>\n' + view, 1, '有效的模块标识符'],
  ['setup data', '<script setup>const fmt = 1</script>\n' + moduleTag + '\n' + view, 2, '脚本绑定冲突'],
  ['prop', '<script setup>defineProps<{ fmt: string }>()</script>\n' + moduleTag + '\n' + view, 2, '脚本绑定冲突'],
  ['logic access', "<script setup>\nimport fmt from '../utils/fmt.wxs'\nfunction logic() { return fmt.format(1) }\n</script>\n" + view, 3, '只能在模板中使用'],
  ['named import', "<script setup>\nimport { fmt } from '../utils/fmt.wxs'\n</script>\n" + view, 2, '默认导入'],
  ['missing entry', '<wxs module="fmt" src="./missing.wxs" />\n' + view, 1, '找不到 WXS 文件'],
  ['bad inline syntax', '<script lang="wxs" module="fmt">\nvar good = 1\nvar x = () => 1\n</script>\n' + view, 3, '不支持 ES6']
])('reports %s with the original SFC line', async (_kind, source, line, message) => {
  const { result, input } = await project({ ['src/' + page]: source })
  expect(result.errors).toEqual([expect.objectContaining({
    file: join(input, page), line, message: expect.stringContaining(message)
  })])
})

it('locates calls to undeclared WXS modules in template expressions', async () => {
  const { result, input } = await project({
    ['src/' + page]: '<script setup>const price = 12</script>\n\n<template>\n<view>{{ missing.money(price) }}</view>\n</template>'
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toContainEqual({
    file: join(input, page), line: 4, message: expect.stringContaining('未声明 WXS 模块 missing')
  })
  expect(result.warnings.some(warning => warning.message.includes('non-native WXML expression'))).toBe(false)
})

it('reports only the original SFC location for malformed inline WXS', async () => {
  const { result, input } = await project({
    ['src/' + page]: '<!-- leading line -->\n\n<wxs module="fmt">\nvar value = ;\n</wxs>\n' + view
  })
  expect(result.errors).toEqual([expect.objectContaining({
    file: join(input, page), line: 4, message: `${join(input, page)}:4: WXS: 语法错误：Unexpected token`
  })])
})

it('locates unsupported WXS event handlers without emitting a native event binding', async () => {
  const { result, input, output } = await project({
    ['src/' + page]: '<wxs module="m">module.exports = { f: function () {} }</wxs>\n' +
      '<template>\n<view @tap="m.f()" :change:prop="m.f" />\n</template>'
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([{
    file: join(input, page), line: 3, message: expect.stringContaining('@tap 的 WXS 处理器仅支持原生元素上的模块成员')
  }])
  const wxml = await readFile(join(output, 'pages/index.wxml'), 'utf8')
  expect(wxml).not.toMatch(/bind:?tap/)
  expect(wxml).toContain('change:prop="{{m.f}}"')
})

it('uses the lexical WXS module at the page and two inline depths and rebases authored paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fmp-wxs-inline-'))
  roots.push(root)
  const input = join(root, 'src')
  const output = join(root, 'out')
  const fixture = fileURLToPath(new URL('../fixtures/dx-parity/wxs-p2/src', import.meta.url))
  await cp(fixture, input, { recursive: true })
  const result = await new Vue3MiniprogramCompiler({ input, output }).compile()
  expect(result.errors).toEqual([])
  expect(result.warnings.filter(warning => warning.message.includes('WXS'))).toEqual([])
  const wxml = await readFile(join(output, 'pages/nested/index.wxml'), 'utf8')
  expect(wxml).toMatch(/<wxs module="fmt">\s*module.exports = require\('\.\.\/\.\.\/utils\/page\.wxs'\);\s*<\/wxs>/)
  expect(wxml).toMatch(/<wxs module="fmt_3">\s*var dep = require\('\.\.\/\.\.\/components\/middle\/double\.wxs'\);\s*module.exports = dep;\s*<\/wxs>/)
  expect(wxml).toContain('<wxs module="fmt_4" src="../../components/deep/scripts/grand.wxs" />')
  expect(wxml).toMatch(/<wxs module="ui">\s*module.exports = \{ prop: function \(value\) \{ return value; \} \};\s*<\/wxs>/)
  expect(wxml).toMatch(/Page\s*\{\{fmt\.number\(12\)\}\}/)
  expect(wxml).toMatch(/Child\s*\{\{fmt_3\.number\(\(12\)\)\}\}/)
  expect(wxml).toMatch(/Grand\s*\{\{fmt_4\.number\(\(\(12\)\)\)\}\}/)
  expect(wxml).toContain('{{fmt_2}}')
  expect(wxml).toContain('bindtap="{{fmt_4.tap}}"')
  expect(wxml).toContain('catchtouchmove="{{fmt_4.move}}"')
  expect(wxml).toContain('change:prop="{{fmt_4.change}}"')
  expect(wxml).toContain('prop="{{ui.prop(((12)))}}"')
  expect(wxml).not.toMatch(/<(?:child|grand)\b/i)
  const script = await readFile(join(output, 'pages/nested/index.js'), 'utf8')
  expect(script).toContain('onWxsTap')
  expect(script).not.toContain('fmt_4')
  for (const path of ['components/deep/scripts/grand.wxs', 'components/deep/scripts/times.wxs', 'components/middle/double.wxs']) {
    expect(await readFile(join(output, path), 'utf8')).toBe(await readFile(join(input, path), 'utf8'))
  }
})

it('warns at the WXS call site when a logic-layer callback is missing', async () => {
  const { result, input, output } = await project({
    ['src/' + page]: '<script setup>function present() {}</script>\n' + moduleTag +
      '\n<template><view @click="fmt.tap" /></template>',
    'src/utils/fmt.wxs': "function tap(event, owner) {\n  owner.callMethod('present');\n  owner.callMethod('missing');\n}\nmodule.exports = { tap: tap }"
  })
  expect(result.errors).toEqual([])
  expect(result.warnings.filter(warning => warning.message.includes('callMethod'))).toEqual([{
    file: join(input, 'utils/fmt.wxs'), line: 3, message: 'WXS: callMethod 找不到逻辑层方法 "missing"'
  }])
  expect(await readFile(join(output, 'pages/index.wxml'), 'utf8')).toContain('bindtap="{{fmt.tap}}"')
})

it('checks a stable WXS callback name through a local owner alias without rewriting the WXS', async () => {
  const code = "function tap(event, owner) {\n  var host = owner;\n  var method = 'missing';\n  host.callMethod(method);\n}\nmodule.exports = { tap: tap };"
  const { result, input, output } = await project({
    ['src/' + page]: moduleTag + '\n<template><view @tap="fmt.tap" /></template>',
    'src/utils/fmt.wxs': code
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toContainEqual({
    file: join(input, 'utils/fmt.wxs'), line: 4, message: 'WXS: callMethod 找不到逻辑层方法 "missing"'
  })
  expect(await readFile(join(output, 'utils/fmt.wxs'), 'utf8')).toBe(code)
})

it('warns on camelCase WXS style keys at the authored property line without rewriting the object', async () => {
  const { result, input, output } = await project({
    ['src/' + page]: `<wxs module="fmt">
function move(event) {
  event.instance.setStyle({
    backgroundColor: '#ffe678',
    'fontSize': '12px',
    WebkitTransform: 'scale(1)',
    'border-color': 'black'
  })
}
module.exports = { move: move } // trailing comment
</wxs>
<template><view @touchmove="fmt.move" /></template>`
  })
  expect(result.errors).toEqual([])
  expect(result.warnings).toEqual([
    { file: join(input, page), line: 4, message: expect.stringContaining("'background-color'") },
    { file: join(input, page), line: 5, message: expect.stringContaining("'font-size'") },
    { file: join(input, page), line: 6, message: expect.stringContaining("'-webkit-transform'") }
  ])
  const wxml = await readFile(join(output, 'pages/index.wxml'), 'utf8')
  expect(wxml).toContain("backgroundColor: '#ffe678'")
  expect(wxml).toContain("WebkitTransform: 'scale(1)'")
  expect(wxml).toContain('module.exports = { move: move }; // trailing comment')
})

it.each([
  ["import { ref } from 'vue'\nconst n = ref(1)", 3, 'script setup 使用了 ref()'],
  ['withDefaults(defineProps<{ value?: number[] }>(), { value: () => [] })', 2, '不能使用函数默认值']
])('explains the source construct instead of the AST type for an inline script blocker', async (script, line, reason) => {
  const { result, input } = await project({
    ['src/' + page]: '<script setup>import K from "../components/K.vue"</script>\n<template><K /></template>',
    'src/components/K.vue': `<script setup lang="ts">\n${script}\n</script>\n<template fmp-mode="inline"><view /></template>`
  })
  expect(result.errors).toEqual([expect.objectContaining({
    file: join(input, 'components/K.vue'), line, message: expect.stringContaining(reason)
  })])
})

it('reports why and where an imported child requires a native instance', async () => {
  const { result, input } = await project({
    ['src/' + page]: '<script setup>import K from "../components/K.vue"</script>\n<template><K /></template>',
    'src/components/K.vue': '<script setup>import G from "./G.vue"</script>\n<template fmp-mode="inline"><view><G /></view></template>',
    'src/components/G.vue': '<script setup>\nimport { ref } from "vue"\nconst n = ref(1)\n</script>\n<template><view>{{n}}</view></template>'
  })
  expect(result.errors).toEqual([expect.objectContaining({
    file: join(input, 'components/G.vue'), line: 3, message: expect.stringContaining('import ./G.vue: script setup 使用了 ref()')
  })])
})

it.each([
  ['WXS event modifier', '  <view\n    @tap.prevent="m.tap" />', 5, '@tap.prevent'],
  ['nested v-for', '  <view>\n    <text v-for="n in 2">{{ n }}</text>\n  </view>', 5, 'v-for'],
  ['root v-for', '  <view v-for="n in 2">{{ n }}</view>', 4, 'v-for']
])('reports the authored component and line for a forced-inline %s blocker', async (_kind, template, line, blocker) => {
  const { result, input } = await project({
    ['src/' + page]: '<script setup>import K from "../components/K.vue"</script>\n<template><K /></template>',
    'src/components/K.vue': '<wxs module="m">module.exports = { tap: function () {} }</wxs>\n\n' +
      `<template fmp-mode="inline">\n${template}\n</template>`
  })
  const file = join(input, 'components/K.vue')
  expect(result.errors).toEqual([expect.objectContaining({
    file, line, message: expect.stringContaining(`${file}:${line}: <K> cannot inline ${file}: ${blocker}`)
  })])
})
