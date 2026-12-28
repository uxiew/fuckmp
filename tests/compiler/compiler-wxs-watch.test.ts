import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import { logger } from '@/utils/index.js'

it('updates WXS in watch mode and recompiles only direct, transitive and inline consumers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fmp-wxs-watch-'))
  const output = join(root, 'dist')
  const dependency = 'utils/dep.wxs'
  const consumers = ['pages/direct.vue', 'pages/inline.vue', 'pages/import.vue', 'components/Inline.vue', 'components/External.vue']
  const view = '<template><view>{{ fmt.value }}</view></template>'
  const compileInfo = vi.spyOn(logger, 'info')
  const compileSuccess = vi.spyOn(logger, 'success')
  const compileError = vi.spyOn(logger, 'error').mockImplementation(() => {})
  const compiler = new Vue3MiniprogramCompiler({ input: root, output })
  let watcher: Awaited<ReturnType<typeof compiler.watch>> | undefined

  const write = async (file: string, content: string) => {
    const path = join(root, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  const compiled = () => compileInfo.mock.calls
    .map(([message]) => message)
    .filter(message => message.startsWith('编译文件: '))
    .sort()
  const expected = consumers.map(file => '编译文件: ' + join(root, file)).sort()
  const artifact = () => readFile(join(output, dependency), 'utf8')

  try {
    await write(dependency, 'module.exports = { value: 1 };')
    await write('utils/entry.wxs', "module.exports = require('@/utils/dep.wxs');")
    await write('pages/direct.vue', '<wxs module="fmt" src="../utils/entry.wxs" />' + view)
    await write('components/External.vue', '<script lang="wxs" module="fmt" src="../utils/dep.wxs" />' + view)
    await write('pages/import.vue', '<script setup>import fmt from "../utils/dep.wxs"</script>' + view)
    await write('components/Inline.vue', `<wxs module="fmt">module.exports = require('/utils/dep.wxs');</wxs>
<template fmp-mode="inline"><view>{{ fmt.value }}</view></template>`)
    await write('pages/inline.vue', '<script setup>import Child from "../components/Inline.vue"</script><template><view><Child /></view></template>')
    await write('pages/unrelated.vue', '<template><view>unrelated</view></template>')

    watcher = await compiler.watch()
    await once(watcher, 'ready')
    await vi.waitFor(async () => {
      expect(await readFile(join(output, 'pages/inline.wxml'), 'utf8')).toContain("require('../utils/dep.wxs')")
      expect(await readFile(join(output, 'pages/unrelated.wxml'), 'utf8')).toContain('unrelated')
      expect(compileSuccess.mock.calls.filter(([message]) => message.startsWith('新文件编译完成: '))).toHaveLength(consumers.length + 1)
    }, { timeout: 10000 })
    expect(await artifact()).toBe('module.exports = { value: 1 };')
    expect(await readFile(join(output, 'utils/entry.wxs'), 'utf8')).toContain("require('./dep.wxs')")
    compileInfo.mockClear()

    await write(dependency, 'module.exports = { value: 2 };')
    await vi.waitFor(async () => {
      expect(await artifact()).toBe('module.exports = { value: 2 };')
      expect(compiled()).toEqual(expected)
      expect(compileSuccess).toHaveBeenCalledWith('WXS 引用方重新编译完成: ' + join(root, dependency))
    }, { timeout: 10000 })
    compileInfo.mockClear()

    await unlink(join(root, dependency))
    await vi.waitFor(async () => {
      await expect(artifact()).rejects.toMatchObject({ code: 'ENOENT' })
      expect(compiled()).toEqual(expected)
      expect(compileError.mock.calls.filter(([message]) => message.startsWith('文件编译失败: '))).toHaveLength(consumers.length)
    }, { timeout: 10000 })
    expect(compileError.mock.calls).toContainEqual([
      '文件编译失败: ' + join(root, 'pages/direct.vue'),
      expect.objectContaining({ message: expect.stringContaining('找不到 WXS 文件') })
    ])
    compileInfo.mockClear()
    compileSuccess.mockClear()

    await write(dependency, 'module.exports = { value: 3 };')
    await vi.waitFor(async () => {
      expect(await artifact()).toBe('module.exports = { value: 3 };')
      expect(compiled()).toEqual(expected)
      expect(compileSuccess).toHaveBeenCalledWith('WXS 引用方重新编译完成: ' + join(root, dependency))
    }, { timeout: 10000 })

    const unrelated = join(root, 'pages/unrelated.vue')
    watcher.emit('all', 'change', join(root, dependency))
    await write('pages/unrelated.vue', '<template><view>unrelated-2</view></template>')
    await vi.waitFor(() => expect(compileSuccess).toHaveBeenCalledWith('文件重新编译完成: ' + unrelated), { timeout: 10000 })
    expect(compiled()).toEqual([...expected, '编译文件: ' + unrelated].sort())
  } finally {
    await watcher?.close()
    compileInfo.mockRestore()
    compileSuccess.mockRestore()
    compileError.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
