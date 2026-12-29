/**
 * npm 发布包契约一致性审计。
 */

import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FUCKMP_VERSION } from '@/version.js'
import { version as entryVersion } from '@/index.js'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'

interface PackageJson {
  version: string
  main: string
  types: string
  bin: Record<string, string>
  files: string[]
}

const packageJson = JSON.parse(readProjectFile('package.json')) as PackageJson
const sourceEntry = readProjectFile('src/index.ts')
const readme = readProjectFile('README.md')

describe('npm 发布包契约一致性', () => {
  it('package.json files 不应声明源码中不存在的非生成目录', () => {
    const generatedEntries = new Set(['dist'])
    const missingEntries = packageJson.files
      .filter(entry => !generatedEntries.has(entry))
      .filter(entry => !existsProjectFile(entry))

    expect(missingEntries).toEqual([])
  })

  it('package.json main/types/bin 指向当前构建输出约定', () => {
    expect(packageJson.main).toBe('./dist/index.js')
    expect(packageJson.types).toBe('./dist/index.d.ts')
    expect(packageJson.bin).toEqual({
      fuckmp: './dist/cli/index.js',
      fmp: './dist/cli/index.js'
    })
  })

  it('README 示例中的根入口 API 必须由 src/index.ts 公开导出', () => {
    expect(readme).toContain('import { FuckMPCompiler } from \'fuckmp\'')
    expect(sourceEntry).toContain('FuckMPCompiler')
    expect(sourceEntry).toContain('Vue3MiniprogramCompiler')
    expect(sourceEntry).toContain('createCompiler')
  })

  it('ESM 根入口便捷 API 不应依赖 CommonJS require，并公开 defineConfig', () => {
    expect(sourceEntry).not.toContain('require(')
    expect(sourceEntry).toContain('defineConfig')
  })

  it('仓库具备开源许可证、CI 工作流以及现代纯 ESM exports/sideEffects/engines 契约', () => {
    expect(existsProjectFile('LICENSE')).toBe(true)
    expect(existsProjectFile('.github/workflows/ci.yml')).toBe(true)
    expect(packageJson.files).toContain('LICENSE')

    const fullPkg = JSON.parse(readProjectFile('package.json')) as Record<string, unknown>
    expect(fullPkg.version).toBe(FUCKMP_VERSION)
    expect(entryVersion).toBe(FUCKMP_VERSION)
    expect(new Vue3MiniprogramCompiler({ input: 'src', output: 'dist', appId: 'touristappid' }).getVersion()).toBe(FUCKMP_VERSION)
    expect(fullPkg.publishConfig).toEqual({ access: 'public', tag: 'beta' })
    expect(fullPkg.type).toBe('module')
    expect(fullPkg.sideEffects).toBe(false)
    expect(fullPkg.engines).toMatchObject({
      node: '>=22.12.0'
    })
    expect(fullPkg.exports).toMatchObject({
      '.': {
        types: './dist/index.d.ts',
        default: './dist/index.js'
      },
      './wxs': {
        types: './wxs.d.ts'
      },
      './package.json': './package.json'
    })
  })

  it('parseTSConfigPaths 支持带注释与尾逗号的 JSONC tsconfig.json', async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { parseTSConfigPaths } = await import('@/utils/path-resolver.js')

    const dir = mkdtempSync(join(tmpdir(), 'fuckmp-jsonc-tsconfig-'))
    try {
      const tsconfigPath = join(dir, 'tsconfig.json')
      writeFileSync(tsconfigPath, `{
        // 行注释
        /* 块注释 */
        "compilerOptions": {
          "baseUrl": ".",
          "paths": {
            "@/*": ["src/*"],
            "@shared/*": ["shared/*"],
          },
        },
      }`, 'utf8')

      const aliases = parseTSConfigPaths(tsconfigPath)
      expect(aliases['@']).toBe(join(dir, 'src'))
      expect(aliases['@shared']).toBe(join(dir, 'shared'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * 读取项目内文本文件。
 */
function readProjectFile(relativePath: string): string {
  return readFileSync(projectPath(relativePath), 'utf8')
}

/**
 * 判断项目内路径是否存在。
 */
function existsProjectFile(relativePath: string): boolean {
  return existsSync(projectPath(relativePath))
}

/**
 * 拼接项目绝对路径。
 */
function projectPath(relativePath: string): string {
  return join(process.cwd(), relativePath)
}
