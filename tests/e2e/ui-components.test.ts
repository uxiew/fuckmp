import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse as parseScript } from '@babel/parser'
import glob from 'fast-glob'
import { parse as parseWxss } from 'postcss'
import { expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import type { File } from '@babel/types'
import type { UiComponent } from '@/transformer/ui/contract.js'
import { readWxsModules, withUiForm } from '../helpers/ui-form.js'
import { dispatchWeChatEvent, flushWeChatWatchers } from '../helpers/native-wechat.js'
import { collectUiBindings } from '@/transformer/ui/registry.js'

vi.mock('@/transformer/ui/registry.js', async importOriginal => {
  const actual = await importOriginal<typeof import('@/transformer/ui/registry.js')>()
  const fixtures: Record<string, UiComponent> = {
    Scaffolding: {
      kind: 'inline',
      root: { tag: 'view', children: [
        { tag: 'view', className: 'fmp-ui-heading', children: [{ slot: 'heading' }] },
        { slot: 'default' }
      ] }
    },
    Choose: {
      kind: 'inline',
      props: { choice: { type: 'string' } },
      root: { tag: 'view' },
      modelWrite: { event: 'tap', source: { prop: 'choice' } }
    },
    Dismiss: {
      kind: 'inline',
      root: { tag: 'view' },
      modelWrite: { event: 'tap', source: { constant: false } }
    },
    ChooseIndex: {
      kind: 'inline',
      props: { choices: { type: 'string-array' } },
      root: { tag: 'picker' },
      modelWrite: { event: 'change', source: { indexInto: 'choices' } }
    },
    Stateful: {
      kind: 'native',
      tag: 'fmp-ui-stateful',
      source: 'components/Stateful.vue',
      events: { activate: 'change' },
      props: { caption: { type: 'string' } },
      root: { map: [{ prop: 'caption', to: 'attr', name: 'label' }] },
      slots: ['default', 'heading']
    }
  }
  return {
    ...actual,
    collectUiBindings(ast: File) {
      const bindings = actual.collectUiBindings(ast)
      for (const node of ast.program.body) {
        if (node.type !== 'ImportDeclaration' || node.source.value !== 'fuckmp/ui') continue
        for (const spec of node.specifiers) {
          if (spec.type === 'ImportSpecifier' && spec.imported.type === 'Identifier' && fixtures[spec.imported.name]) {
            bindings.set(spec.local.name, fixtures[spec.imported.name])
          }
        }
      }
      return bindings
    }
  }
})

it.each(['Page', 'Component'] as const)('%s：内联契约声明属性值、常量和索引转换写回', async register => {
  await withUiForm(register, `
import { ref } from 'vue'
import { Choose, Dismiss, ChooseIndex } from 'fuckmp/ui'
const rows = ref([{ id: 1, choice: 'B', picked: '' }])
const open = ref(true)
const choices = ref(['A', 'B'])
const chosen = ref('')
const quoted = ref('')
const observed = ref('')
function inspect() { observed.value = rows.value[0].picked }
`, `<view>
  <Choose v-for="(row, i) in rows" :key="row.id" id="prop" :choice="row.choice" v-model="row.picked" @tap="inspect" />
  <Dismiss id="constant" v-model="open" />
  <ChooseIndex id="index" :choices="choices" v-model="chosen" />
  <Choose id="quoted" choice='say "hi"' v-model="quoted" />
</view>`, async ({ wxml, instance, warnings }) => {
    expect(warnings).toEqual([])
    dispatchWeChatEvent(instance, wxml, '#prop', 'tap', undefined, { row: instance.data.rows[0], i: 0 })
    dispatchWeChatEvent(instance, wxml, '#constant', 'tap')
    dispatchWeChatEvent(instance, wxml, '#index', 'change', { value: '1' })
    dispatchWeChatEvent(instance, wxml, '#index', 'change', { value: '2' })
    expect(wxml).toContain('data-fmp-ui-model-value="{{fmpWxmlLiterals.s0}}"')
    dispatchWeChatEvent(instance, wxml, '#quoted', 'tap', undefined, readWxsModules(wxml))
    await flushWeChatWatchers()
    expect(instance.viewData).toMatchObject({ rows: [{ picked: 'B' }], observed: 'B', open: false, chosen: 'B' })
    expect(instance.viewData.quoted).toBe('say "hi"')
    expect(instance.viewData).toEqual(instance.data)
  }, { literalWxs: true })
})

it('内联媒体列表在 Page/Component 中按需生成 WXML/WXSS，不增加 JS、WXS 或组件注册', async () => {
  await usingProject(async ({ compile, read, files }) => {
    const script = `<script setup>
import { ref } from 'vue'
import { GridRow as MediaRow, GridCol } from 'fuckmp/ui'
import { Icon as MediaIcon } from 'fuckmp/ui'
const rows = ref([{ id: 'photo', title: '图像', span: 12, src: '/a.png', gutter: 16 }])
</script>`
    const page = 'pages/index/index'
    const child = 'components/Media'
    const plainScript = script.replace(/^import .* from 'fuckmp\/ui'\n/gm, '')
    await compile('plain', {
      [page]: `${plainScript}<template><view>{{rows.length}}</view></template>`,
      [child]: `${plainScript}<template><view>{{rows.length}}</view></template>`
    })
    const result = await compile('ui', {
      [page]: `${script}
<template>
  <media-row v-for="row in rows" :key="row.id" :gutter="row.gutter" align="center" justify="space-between" :wrap="false">
    <GridCol :span="row.span" offset="6"><text>{{row.title}}</text></GridCol>
    <GridCol span="6"><MediaIcon v-if="row.id" :src="row.src" name="search" :size="18" /></GridCol>
  </media-row>
</template>`,
      [child]: `${script}<template><GridCol span="24"><input /></GridCol></template>`
    })
    expect(result).toEqual([])
    const wxml = await read('ui', page, 'wxml')
    expect(wxml).toContain('wx:for="{{rows}}"')
    expect(wxml).toContain('wx:key="id"')
    expect(wxml).toContain('fmp-ui-grid-row-align-center fmp-ui-grid-row-justify-space-between fmp-ui-grid-row-nowrap')
    expect(wxml).toContain('--fmp-ui-grid-half-gutter:{{(row.gutter * 1 / 2)}}rpx;')
    expect(wxml).toContain('flex-basis:{{(row.span * 100 / 24)}}%;')
    expect(wxml).toContain('margin-left:25%;')
    expect(wxml).toContain('<view wx:if="{{row.id}}" class="fmp-ui-icon">')
    expect(wxml).toContain('<icon wx:if="{{!(row.src)}}" type="search" size="18" />')
    expect(wxml).toContain('<image wx:if="{{row.src}}" mode="aspectFit" src="{{row.src}}" style="width:18px;height:18px;" />')
    expect(wxml).not.toMatch(/<(?:media-row|grid-col|media-icon|wxs)\b/)
    expect(await read('ui', child, 'wxml')).toContain('class="fmp-ui-grid-col" style="flex-basis:100%;max-width:100%;"')
    for (const name of [page, child]) {
      const wxss = await read('ui', name, 'wxss')
      expect(() => parseWxss(wxss)).not.toThrow()
      expect(wxss.match(/\.fmp-ui-grid-col\s*\{/g)).toHaveLength(1)
      expect(JSON.parse(await read('ui', name, 'json')).usingComponents).toEqual({})
      expect(await read('ui', name, 'js')).toEqual(await read('plain', name, 'js'))
    }
    expect(await read('ui', child, 'wxss')).not.toMatch(/fmp-ui-(?:grid-row|icon)\b/)
    expect(await files('ui')).toEqual(await files('plain'))
  })
})

it('定位不支持的值，不覆盖显式导入的同名项目组件', async () => {
  await usingProject(async ({ compile, read }) => {
    const page = 'pages/index/index'
    const warnings = await compile('ui', {
      'components/GridRow': '<template><text>project row</text></template>',
      [page]: `<script setup>
import GridRow from '../../components/GridRow.vue'
import { GridRow as Layout, GridCol, Icon as LibraryIcon } from 'fuckmp/ui'
const align = 'center'
function pick() { return 12 }
</script>
<template>
  <Layout :align="align" :style="{ color: 'red' }" class="media">
    <GridCol :span="pick()" />
    <GridRow />
    <LibraryIcon src="/asset.png" @click="pick" class="small" label="A &amp; B" />
  </Layout>
</template>`
    })
    expect(warnings).toContainEqual(expect.objectContaining({
      file: expect.stringContaining('/pages/index/index.vue'), line: 9,
      message: expect.stringContaining('<GridCol> 的 span')
    }))
    const wxml = await read('ui', page, 'wxml')
    expect(wxml).toContain("align === 'center' ? 'fmp-ui-grid-row-align-center'")
    expect(wxml).toContain('style="color: red;"')
    expect(wxml).toContain('class="fmp-ui-grid-row media ')
    expect(wxml).toContain('style="flex-basis:100%;max-width:100%;"')
    expect(wxml).toContain('<grid-row></grid-row>')
    expect(wxml).toContain('<view aria-label="{{fmpWxmlLiterals.s0}}" bind:tap="pick" class="fmp-ui-icon small">')
    expect(readWxsModules(wxml).fmpWxmlLiterals?.s0).toBe('A & B')
    expect(wxml).not.toContain('pick()')
    expect(JSON.parse(await read('ui', page, 'json')).usingComponents).toEqual({ 'grid-row': '../../components/GridRow' })
  })
})

it('按声明分派静态插槽；原生类型复用 Component 和 v-model 协议', async () => {
  await usingProject(async ({ compile, read }) => {
    const page = 'pages/index/index'
    const warnings = await compile('ui', {
      'components/Stateful': `<template><view><slot name="heading" /><slot /></view></template>
<script setup>
defineProps({ label: String })
const model = defineModel({ default: '' })
</script>`,
      [page]: `<script setup>
import { ref } from 'vue'
import { Scaffolding, Stateful as Interactive } from 'fuckmp/ui'
const name = ref('hello')
function change(value) {}
</script>
<template>
  <Scaffolding><template #heading><text>Inline heading</text></template><text>Body</text></Scaffolding>
  <Interactive caption="Label" v-model="name" @activate="change">
    <template #heading><text>Native heading</text></template>
    <text>Native body</text>
  </Interactive>
</template>`
    })
    expect(warnings).toEqual([])
    const wxml = await read('ui', page, 'wxml')
    expect(wxml).toContain('<view class="fmp-ui-heading"><text>Inline heading</text></view><text>Body</text>')
    expect(wxml).toContain('<fmp-ui-stateful label="Label"')
    expect(wxml).toContain('bind:update:modelValue=')
    expect(wxml).toContain('bind:change="change"')
    expect(wxml).toContain('<view slot="heading"><text>Native heading</text></view>')
    expect(JSON.parse(await read('ui', page, 'json')).usingComponents).toEqual({ 'fmp-ui-stateful': '../../components/Stateful' })
    expect(await read('ui', 'components/Stateful', 'js')).toContain('Component(')
  })
})

it('只为存在的隐式组件注册 usingComponents，缺失的 PascalCase 组件给出定位', async () => {
  await usingProject(async ({ compile, read }) => {
    const page = 'pages/index/index'
    const warnings = await compile('ui', {
      'components/Existing': '<template><view /></template>',
      [page]: '<template>\n<view><Existing /><Space /><Button /></view>\n</template>'
    })
    expect(warnings).toEqual(['Space', 'Button'].map(tag => expect.objectContaining({
      line: 2, message: expect.stringContaining(`<${tag}>`)
    })))
    expect(JSON.parse(await read('ui', page, 'json')).usingComponents).toEqual({ existing: '../../components/Existing' })
  })
})

it('库样式与混合页面的产物不生成通配选择器、插值引号实体或字符串转义', async () => {
  const names = 'Text Divider Tag Card Cell GridRow GridCol Icon Space Flex Layout LayoutHeader LayoutContent LayoutFooter LayoutSider Button Input Textarea Switch Checkbox CheckboxGroup Radio RadioGroup'.split(' ')
  const specs = collectUiBindings(parseScript(`import { ${names.join(', ')} } from 'fuckmp/ui'`, { sourceType: 'module' }))
  expect([...specs.values()].every(Boolean)).toBe(true)
  const noUniversalSelectors = (wxss: string) => parseWxss(wxss).walkRules(rule => {
    expect(rule.selector).not.toMatch(/(^|[\s>+~,(|])\*(?=$|[\s>+~,.#:\[)])/)
  })
  for (const spec of specs.values()) noUniversalSelectors(spec?.wxss ?? '')
  await usingProject(async ({ compile, read }) => {
    const page = 'pages/index/index'
    const child = 'components/LocalTile'
    const warnings = await compile('safe', {
      [child]: '<template><view><slot /></view></template>',
      [page]: `<script setup>
import { ref } from 'vue'
import { ${names.join(', ')} } from 'fuckmp/ui'
import LocalTile from '../../components/LocalTile.vue'
const selected = ref('say "hi"')
const items = [{ id: 1 }]
</script>
<template><view>
${names.filter(name => !['Space', 'RadioGroup'].includes(name)).map(name => `<${name} />`).join('')}
<Space><template #default><template v-for="item in items" :key="item.id"><view class="own" v-if="item.id">a</view><text>b</text></template><LocalTile>c</LocalTile><view><text>d</text></view></template></Space>
<RadioGroup v-model="selected"><Radio value='say "hi"'>double</Radio><Radio value="it's">single</Radio><Radio value="a\\b">backslash</Radio></RadioGroup>
<view :title='selected === "say \\"hi\\""'>e</view>
<view :data-info='{ label: "quoted" }'>f</view>
<view :data-path="'a\\\\b'">g</view>
</view></template>`
    })
    expect(warnings).toEqual([])
    const wxml = await read('safe', page, 'wxml')
    noUniversalSelectors(await read('safe', page, 'wxss'))
    for (const [, expression] of wxml.matchAll(/\{\{((?:'(?:\\.|[^'\\])*'|}(?!})|[^'}])*?)}}/g)) {
      expect(expression).not.toMatch(/&quot;|\\/)
    }
    expect(wxml).toContain('class="fmp-ui-space-item own">a</view>')
    expect(wxml).toContain('<text class="fmp-ui-space-item">b</text>')
    expect(wxml).toContain('<view class="fmp-ui-space-item"><local-tile>c</local-tile></view>')
    expect(wxml).toContain('<view class="fmp-ui-space-item"><text>d</text></view>')
    expect(wxml).toMatch(/checked="{{__fmpUiSelected\d+\.value === fmpWxmlLiterals\.s0}}"/)
    expect(wxml).toContain('title="{{selected === fmpWxmlLiterals.s0}}"')
    expect(wxml).toMatch(/data-info="{{\{\s*label: 'quoted'\s*}}}"/)
    expect(wxml).toContain('data-path="{{fmpWxmlLiterals.s2}}"')
    for (const [, script] of wxml.matchAll(/<wxs module="\w+">([\s\S]*?)<\/wxs>/g)) {
      expect(script).not.toContain('\\')
    }
    expect(readWxsModules(wxml).fmpWxmlLiterals).toEqual({ s0: 'say "hi"', s1: "it's", s2: 'a\\b' })
  })
})

async function usingProject(test: (project: {
  compile: (target: string, files: Record<string, string>) => Promise<unknown[]>
  read: (target: string, file: string, extension: string) => Promise<string>
  files: (target: string) => Promise<string[]>
}) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'fuckmp-ui-'))
  const input = join(dir, 'input')
  try {
    await test({
      async compile(target, sources) {
        const compiler = new Vue3MiniprogramCompiler({ input, output: join(dir, target), appId: 'touristappid' })
        const warnings: Parameters<typeof compiler.compileFile>[1] = []
        for (const [path, source] of Object.entries(sources)) {
          const filename = join(input, `${path}.vue`)
          await mkdir(dirname(filename), { recursive: true })
          await writeFile(filename, source)
          await compiler.compileFile(filename, warnings)
        }
        return warnings
      },
      async read(target, file, extension) {
        const content = await readFile(join(dir, target, `${file}.${extension}`), 'utf8')
        return extension === 'js' ? content.replace(/^.*\d{4}-\d\d-\d\dT[\d:.]+Z.*$/m, '') : content
      },
      async files(target) {
        return (await glob('**/*', { cwd: join(dir, target) })).sort()
      }
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
