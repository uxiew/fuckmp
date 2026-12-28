import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { realpathSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { canonicalPath, projectRelativePath } from '@/utils/path-utils.js'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('projectRelativePath', () => {
  it('把符号链接根目录和 realpath 后的文件算成同一项目内路径', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fuckmp-realpath-'))
    dirs.push(root)
    const src = join(root, 'src')
    await mkdir(join(src, 'components'), { recursive: true })
    const file = join(src, 'components', 'Box.vue')
    await writeFile(file, '<template><view /></template>')

    const linkedRoot = src
    const realFile = realpathSync(file)
    expect(projectRelativePath(linkedRoot, realFile).replace(/\\/g, '/')).toBe('components/Box.vue')
    expect(projectRelativePath(linkedRoot, join(src, 'components', 'Box')).replace(/\\/g, '/')).toBe('components/Box')
    expect(canonicalPath(linkedRoot)).toBe(realpathSync(src))

    // 未收成真实路径时，macOS 临时目录会把项目内文件算成目录外。
    const raw = relative(linkedRoot, realFile).replace(/\\/g, '/')
    if (linkedRoot !== realpathSync(linkedRoot)) {
      expect(raw.startsWith('../')).toBe(true)
    }
  })
})

describe('符号链接输入目录下的本地组件注册', () => {
  it('静态导入的项目内组件不会被误判为源码目录之外', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fuckmp-symlink-input-'))
    dirs.push(root)
    const src = join(root, 'src')
    const output = join(root, 'dist')
    await mkdir(join(src, 'components'), { recursive: true })
    await mkdir(join(src, 'pages', 'index'), { recursive: true })
    await writeFile(join(src, 'components', 'Box.vue'), `
      <template><view>{{ label }}</view></template>
      <script setup lang="ts">
      const label = 'ok'
      </script>
    `)
    await writeFile(join(src, 'pages', 'index', 'index.vue'), `
      <template><Box /></template>
      <script setup lang="ts">
      import Box from '../../components/Box.vue'
      </script>
    `)

    const result = await new Vue3MiniprogramCompiler({
      input: src,
      output,
      appId: 'wx1234567890abcdef'
    }).compile()

    expect(result.errors).toEqual([])
    const pageJson = JSON.parse(await readFile(join(output, 'pages/index/index.json'), 'utf8')) as {
      usingComponents: Record<string, string>
    }
    expect(pageJson.usingComponents.box).toBe('../../components/Box')
  })
})
