import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'

it('编译可直接导入 DevTools 的 Vue 3 DX 探针工程', async () => {
  const input = join(process.cwd(), 'tests/fixtures/dx-parity/src')
  const output = await mkdtemp(join(tmpdir(), 'fuckmp-dx-parity-'))
  try {
    const compiler = new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' })
    const result = await compiler.compile()
    expect(result.errors).toEqual([])
    expect(result.stats.failed).toBe(0)
    const { pages } = JSON.parse(await readFile(join(output, 'app.json'), 'utf8'))
    expect([...pages].sort()).toEqual([
      'pages/async', 'pages/browser', 'pages/css', 'pages/family', 'pages/forms',
      'pages/index', 'pages/platform', 'pages/router', 'pages/state', 'pages/wxs',
    ])
    expect(await readFile(join(output, 'pixel.svg'))).toEqual(await readFile(join(input, 'pixel.svg')))
    const css = await readFile(join(output, 'pages/css.wxss'), 'utf8')
    expect(css).toMatch(/\.fmp-scope-\w+ \.inner\s*\{/)
    const childConfig = JSON.parse(await readFile(join(output, 'components/StyleChild.json'), 'utf8'))
    expect(childConfig.styleIsolation).toBe('apply-shared')
    expect(result.warnings.some(warning => warning.file === join(input, 'pages/css.vue') && warning.message.includes(':deep()'))).toBe(false)
    const wxs = await readFile(join(output, 'pages/wxs.wxml'), 'utf8')
    for (const [name, method] of Object.entries({ fmt: 'money', blk: 'twice', sm: 'triple', external: 'money', local: 'label' })) {
      expect(wxs).toContain(`module="${name}"`)
      expect(wxs).toContain(`{{${name}.${method}(price)}}`)
    }
    expect(wxs.match(/src="\.\.\/utils\/fmt\.wxs"/g)).toHaveLength(2)
    for (const asset of ['utils/fmt.wxs', 'utils/dep.wxs']) {
      expect(await readFile(join(output, asset))).toEqual(await readFile(join(input, asset)))
    }
    expect(await readFile(join(output, 'pages/wxs.js'), 'utf8')).not.toContain('.wxs')
  } finally {
    await rm(output, { recursive: true, force: true })
  }
})
