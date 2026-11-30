import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import glob from 'fast-glob'
import { parse as parseWxss } from 'postcss'
import { expect } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'

export async function verifyInlineUi(
  fixture: { className: string; imports: string; script: string; template: string; native: string; literalWxs?: boolean },
  verify: (result: {
    wxml: string
    wxss: string
    output: string
    path: string
    register: 'Page' | 'Component'
    warnings: Parameters<Vue3MiniprogramCompiler['compileFile']>[1]
  }) => void | Promise<void>
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'fuckmp-inline-ui-'))
  const paths = { Page: 'pages/index/index', Component: 'components/Display' } as const
  const unused = 'components/Unused'
  const input = join(dir, 'input')
  const output = join(dir, 'ui')
  const plain = join(dir, 'plain')
  try {
    await compile(plain, '', fixture.native)
    const warnings = await compile(output, fixture.imports, fixture.template)
    for (const register of ['Page', 'Component'] as const) {
      const path = paths[register]
      const wxml = await read(output, path, 'wxml')
      const wxss = await read(output, path, 'wxss')
      const js = await read(output, path, 'js')
      expect(js).toContain(`${register}(`)
      expect(js).toEqual(await read(plain, path, 'js'))
      expect(JSON.parse(await read(output, path, 'json')).usingComponents).toEqual({})
      expect(wxml).not.toMatch(/\sslot="/)
      if (!fixture.literalWxs) expect(wxml).not.toMatch(/<wxs\b/)
      expect(() => parseWxss(wxss)).not.toThrow()
      expect(wxss.match(new RegExp(`\\.${fixture.className}\\s*\\{`, 'g'))).toHaveLength(1)
      await verify({ wxml, wxss, output, path, register, warnings })
    }
    expect(await read(output, unused, 'wxss')).toEqual(await read(plain, unused, 'wxss'))
    expect(await read(output, unused, 'wxml')).not.toContain(fixture.className)
    expect(await read(output, unused, 'js')).toEqual(await read(plain, unused, 'js'))
    expect(JSON.parse(await read(output, unused, 'json')).usingComponents).toEqual({})
    expect((await glob('**/*', { cwd: output })).sort()).toEqual((await glob('**/*', { cwd: plain })).sort())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }

  async function compile(destination: string, imports: string, template: string) {
    const compiler = new Vue3MiniprogramCompiler({ input, output: destination, appId: 'touristappid' })
    const warnings: Parameters<typeof compiler.compileFile>[1] = []
    for (const path of [...Object.values(paths), unused]) {
      const filename = join(input, `${path}.vue`)
      const script = path === unused ? imports : imports + fixture.script
      const markup = path === unused ? '<view>未使用</view>' : template
      await mkdir(dirname(filename), { recursive: true })
      await writeFile(filename, `<script setup>\n${script}</script>\n<template>\n${markup}\n</template>`)
      await compiler.compileFile(filename, warnings)
    }
    return warnings
  }
}

async function read(output: string, path: string, extension: string): Promise<string> {
  const content = await readFile(join(output, path + '.' + extension), 'utf8')
  return extension === 'js' ? content.replace(/^.*\d{4}-\d\d-\d\dT[\d:.]+Z.*$/m, '') : content
}
