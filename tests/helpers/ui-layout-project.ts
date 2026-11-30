import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import glob from 'fast-glob'
import { parse as parseWxss } from 'postcss'
import { expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'

function output(source: string): string {
  return source.replace(/^.*\d{4}-\d\d-\d\dT[\d:.]+Z.*$/m, '')
}

export function testInlineLayout(
  name: string,
  tag: string,
  props: string,
  unsupported: string,
  assertions: (wxml: string, wxss: string) => void,
  extra?: (tag: string) => string
): void {
  it(`${name} 在 Page 和 Component 中内联，无运行时代码，未使用时不输出样式`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fuckmp-ui-layout-'))
    const input = join(dir, 'input')
    const page = 'pages/index/index'
    const child = 'components/Panel'
    const script = `import { ref } from 'vue'
const rows = ref([{ id: 'a', height: '35vh', scroll: true, gap: [18, 24], align: 'center', justify: 'space-between', wrap: false, direction: 'vertical', vertical: true }])
function pick() { return 24 }`
    const inner = '<text>{{row.id}}</text><view v-for="item in rows" :key="item.id">{{item.id}}</view>'
    const plain = `<view v-for="row in rows" :key="row.id">${inner}</view>`
    const main = (tagName: string) => `<${tagName} v-for="row in rows" :key="row.id" ${props} class="panel" style="color:red">${inner}</${tagName}>`
    const ui = (tagName: string) => `${main(tagName)}
<${tagName} ${unsupported}><text>降级</text></${tagName}>
${extra?.(tagName) ?? ''}`
    const compile = async (target: string, useUi: boolean) => {
      const compiler = new Vue3MiniprogramCompiler({ input, output: join(dir, target), appId: 'touristappid' })
      const warnings: Parameters<typeof compiler.compileFile>[1] = []
      for (const entry of [page, child]) {
        const filename = join(input, `${entry}.vue`)
        const template = useUi ? ui(entry === page ? tag : name) : plain
        await mkdir(dirname(filename), { recursive: true })
        await writeFile(filename, `<script setup>
${script}
import { ${name} } from 'fuckmp/ui'
</script>
<template>
${template}
</template>
<style>.panel { color: blue; }</style>`)
        await compiler.compileFile(filename, warnings)
      }
      return warnings
    }
    const read = (target: string, entry: string, extension: string) =>
      readFile(join(dir, target, `${entry}.${extension}`), 'utf8')
    const files = async (target: string) => (await glob('**/*', { cwd: join(dir, target) })).sort()
    try {
      expect(await compile('plain', false)).toEqual([])
      const warnings = await compile('ui', true)
      expect(warnings).toHaveLength(2)
      for (const entry of [page, child]) {
        const tagName = entry === page ? tag : name
        expect(warnings).toContainEqual(expect.objectContaining({
          file: expect.stringContaining(`/${entry}.vue`), line: 9,
          message: expect.stringContaining(`<${tagName}> 的 ${unsupported.split('=')[0].replace(/^:/, '')}`)
        }))
        const wxml = await read('ui', entry, 'wxml')
        const wxss = await read('ui', entry, 'wxss')
        expect(wxml).toContain('wx:for="{{rows}}" wx:for-item="row"')
        expect(wxml).toContain('wx:key="id"')
        expect(wxml).toContain('wx:for-item="item"')
        expect(wxml).toContain(`class="fmp-ui-${tag} panel"`)
        expect(wxml).toMatch(/style="[^"]*color:red/)
        expect(wxml).not.toMatch(new RegExp(`<(?:${tagName}|wxs)\\b`))
        expect(wxml).not.toContain('pick()')
        expect(wxss.match(new RegExp(`\\.fmp-ui-${tag}\\s*\\{`, 'g'))).toHaveLength(1)
        expect(() => parseWxss(wxss)).not.toThrow()
        expect(await read('plain', entry, 'wxss')).not.toContain('fmp-ui-')
        expect(JSON.parse(await read('ui', entry, 'json')).usingComponents).toEqual({})
        expect(output(await read('ui', entry, 'js'))).toEqual(output(await read('plain', entry, 'js')))
        assertions(wxml, wxss)
      }
      expect(await files('ui')).toEqual(await files('plain'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}

export function testLayoutRegion(name: string, tag: string): void {
  testInlineLayout(name, tag, ':height="row.height" :scroll="row.scroll"', ':height="pick()"', (wxml, wxss) => {
    expect(wxml).toContain("height:{{row.height === row.height * 1 ? (row.height + 'rpx') : row.height}};")
    expect(wxml).toContain(`<scroll-view wx:if="{{row.scroll}}" scroll-y="{{true}}" class="fmp-ui-${tag}-scroll">`)
    expect(wxml).toContain('<block wx:if="{{!(row.scroll)}}">')
    expect(wxml.match(/<text>\{\{row.id\}\}<\/text>/g)).toHaveLength(1)
    expect(wxml.match(/<template is="fmpUiSlot\d+_\d+" data="/g)).toHaveLength(2)
    expect(wxml.match(/<scroll-view\b/g)).toHaveLength(2)
    expect(wxml).toContain(`class="fmp-ui-${tag}" style="height:240rpx;"><scroll-view scroll-y="{{true}}"`)
    expect(wxml).toContain(`class="fmp-ui-${tag}" style="height:50vh;"><block>`)
    expect(wxss).toContain(`.fmp-ui-${tag}-scroll { width: 100%; height: 100%; }`)
  }, tagName => `<${tagName} scroll height="240"><text>滚动</text></${tagName}>
<${tagName} scroll="false" height="50vh"><text>静止</text></${tagName}>`)
}
