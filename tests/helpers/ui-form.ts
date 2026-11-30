import { mkdtemp, readFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { createWeChatInstance, flushWeChatWatchers, loadWeChatRegistration, runWeChatLifecycle } from './native-wechat.js'

export async function withUiForm(
  register: 'Page' | 'Component', script: string, template: string,
  check: (form: {
    instance: ReturnType<typeof createWeChatInstance>
    setData: ReturnType<typeof createWeChatInstance>['setData']
    wxml: string
    wxss: string
    path: string
    warnings: Array<{ file: string; message: string; line?: number }>
  }) => void | Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), 'fuckmp-ui-form-'))
  const output = join(root, 'out')
  const folder = register === 'Page' ? 'pages' : 'components'
  const base = folder + '/Form'
  const path = join(root, base + '.vue')
  const warnings: Array<{ file: string; message: string; line?: number }> = []
  try {
    await mkdir(dirname(path), { recursive: true })
    const compiler = new Vue3MiniprogramCompiler({ input: root, output, appId: 'test-app-id' })
    await writeFile(path, `<script setup>${script}</script>\n<template>\n${template}\n</template>`)
    await compiler.compileFile(path, warnings)
    const { options, wxml, js } = await loadWeChatRegistration(output, base, register)
    expect(js).not.toContain('fuckmp/ui')
    expect(wxml).not.toContain('<wxs')
    expect(JSON.parse(await readFile(join(output, base + '.json'), 'utf8')).usingComponents).toEqual({})
    const wxss = await readFile(join(output, base + '.wxss'), 'utf8')
    const instance = createWeChatInstance(options)
    const setData = instance.setData
    runWeChatLifecycle(instance, register === 'Page' ? 'onLoad' : 'attached')
    await flushWeChatWatchers()
    await check({ instance, setData, wxml, wxss, path, warnings })

    const unused = join(root, folder, 'Unused.vue')
    await writeFile(unused, `<script setup>${script}</script>\n<template><view /></template>`)
    await compiler.compileFile(unused)
    const unusedBase = join(output, folder, 'Unused')
    expect(await readFile(unusedBase + '.wxml', 'utf8')).toMatch(/^<view\s*\/?>(?:<\/view>)?\s*$/)
    expect(await readFile(unusedBase + '.wxss', 'utf8')).not.toContain('fmp-ui-')
    expect(await readFile(unusedBase + '.js', 'utf8')).not.toMatch(/fuckmp\/ui|_fmpUiEvent|_handle(?:Input|Radio|Checkbox)_/)
    expect(JSON.parse(await readFile(unusedBase + '.json', 'utf8')).usingComponents).toEqual({})
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
