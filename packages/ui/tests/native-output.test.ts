import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from 'fuckmp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readComponents, showcaseFiles } from '../scripts/generate.mjs'

const ui = fileURLToPath(new URL('../', import.meta.url))
const components = await readComponents()
const files = showcaseFiles(components)
const controls = components.filter(component => component.inline)

describe('UI native output through the public compiler', () => {
  let root: string
  let output: string
  const read = (path: string) => readFile(join(output, path), 'utf8')
  const normalize = (content: string) => content
    .replace(/^\/\/ 编译时间: .*\n/m, '')
    .replace(/^\/\*# sourceMappingURL=.*?\*\/\s*$/gm, '')
    .replace(/fmp-sfc-[a-f\d]{12}/g, 'fmp-sfc-SCOPE')
    .replace(/fmp-scope-[a-z\d]+/g, 'fmp-scope-SCOPE')
    .replace(/[a-f\d]{16}-comp(?=\W|$)/g, 'PACKAGE-comp')
    .trim()

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'fmp-ui-'))
    const input = join(root, 'src')
    output = join(root, 'out')
    await mkdir(join(root, 'node_modules'))
    await symlink(ui, join(root, 'node_modules/fuckmp-ui'), 'junction')
    const sources = { ...files }
    for (const { name } of controls) {
      const source = files['pages/' + name + '.vue']
      const tag = 'N' + name.split('-').map((part: string) => part[0].toUpperCase() + part.slice(1)).join('')
      const tags = new RegExp('<' + tag + '\\b[^>]*?(?:/>|>[\\s\\S]*?</' + tag + '>)', 'g')
      sources['pages/' + name + '-control.vue'] = source
        .replace(/<template>[\s\S]*?<\/template>/, (template: string) => template.replace(tags, '<view />'))
        .replace(new RegExp("import " + tag + " from 'fuckmp-ui/" + name + "'\\n"), '')
    }
    for (const [path, source] of Object.entries(sources)) {
      const filename = join(input, path)
      await mkdir(dirname(filename), { recursive: true })
      await writeFile(filename, source as string)
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    const result = await compile({ input, output, appId: 'test-app-id' }).finally(() => vi.useRealTimers())
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })

  it.each(components)('matches the $name native output snapshot', async ({ name, dir, inline }) => {
    const page = 'pages/' + name
    const { usingComponents } = JSON.parse(await read(page + '.json'))
    const componentPath = usingComponents?.['n-' + name]
    if (!inline) expect(componentPath).toMatch(/^\.\.\/__fmp_packages\/[a-f\d]+-comp$/)
    const path = inline ? page : relative(output, resolve(output, dirname(page), componentPath))
    const snapshot = (await Promise.all(['wxml', 'wxss', 'json', 'js'].map(async ext =>
      '--- ' + ext.toUpperCase() + ' ---\n' + normalize(await read(path + '.' + ext))))).join('\n\n') + '\n'
    await expect(snapshot).toMatchFileSnapshot(join(dir, 'output.snap'))
  })

  it.each(controls)('adds no component registration or JS for $name', async ({ name }) => {
    const config = JSON.parse(await read('pages/' + name + '.json'))
    const plain = JSON.parse(await read('pages/' + name + '-control.json'))
    expect(config.usingComponents ?? {}).toEqual(plain.usingComponents ?? {})
    expect(await read('pages/' + name + '.js')).toBe(await read('pages/' + name + '-control.js'))
    expect((await readdir(join(output, '__fmp_packages'))).filter(file => file.endsWith('.js')))
      .toHaveLength(components.length - controls.length)
  })

  it('generates homepage, detail titles and source-derived snippets', async () => {
    const { pages } = JSON.parse(await read('app.json'))
    expect(pages[0]).toBe('pages/index/index')
    const index = await read('pages/index/index.wxml')
    for (const { name, title } of components) {
      const page = 'pages/' + name
      expect(pages).toContain(page)
      expect(index).toContain('url="/' + page + '"')
      expect(JSON.parse(await read(page + '.json')).navigationBarTitleText).toBe(title)
      expect(await read(page + '.wxml')).toContain('{{snippet}}')
      expect(await read(page + '.wxml')).toContain('user-select="{{true}}"')
      expect(await read(page + '.wxml')).not.toContain('data-demo-source')
    }
    const button = await read('pages/button.js')
    expect(button).toContain('#icon')
    expect(button).toContain('<text>＋</text>')
    expect(await read('pages/button.wxml')).toMatch(/<n-button type="primary" round="\{\{true\}\}"[^>]*><view slot="icon"><text>＋<\/text><\/view>添加\s*<\/n-button>/)
  })

  it('preserves Space named sizes, style, alignment and wrap without WXS for static props', async () => {
    const wxml = await read('pages/space.wxml')
    expect(wxml).toContain('gap: 12px 16px; justify-content: center; align-items: center; flex-wrap: wrap; flex-direction: row;')
    expect(wxml).toContain('gap: 4px 8px; justify-content: start; align-items: stretch; flex-wrap: wrap; flex-direction: row; width: 140px')
    expect(wxml).toContain('gap: 4px 8px; justify-content: start; align-items: stretch; flex-wrap: nowrap; flex-direction: row; width: 140px')
    expect(wxml).toContain('gap: 6px; justify-content: start; align-items: flex-start; flex-wrap: wrap; flex-direction: column;')
    expect(wxml).not.toContain('<wxs')
  })
})
