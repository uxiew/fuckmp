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
      'pages/index', 'pages/platform', 'pages/router', 'pages/state',
    ])
    expect(await readFile(join(output, 'pixel.svg'))).toEqual(await readFile(join(input, 'pixel.svg')))
    expect(result.warnings).toContainEqual(expect.objectContaining({
      file: join(input, 'pages/css.vue'),
      line: 27,
      message: expect.stringContaining(':deep()'),
    }))
  } finally {
    await rm(output, { recursive: true, force: true })
  }
})
