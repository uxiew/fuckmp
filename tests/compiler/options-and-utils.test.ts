import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as t from '@babel/types'
import { createBuildFailureDiagnostics } from '@/cli/commands/build-diagnostics.js'
import { ConfigManager, DEFAULT_COMPILER_OPTIONS, OptionsValidator } from '@/compiler/options.js'
import {
  CompileCache,
  CompileStats,
  CompilerUtils,
  ErrorCollector,
  PerformanceMonitor
} from '@/compiler/utils.js'
import {
  cloneNode,
  createArrayExpression,
  createArrowFunctionExpression,
  createBlockStatement,
  createBooleanLiteral,
  createCallExpression,
  createExpressionStatement,
  createFunctionExpression,
  createIdentifier,
  createMemberExpression,
  createNumericLiteral,
  createObjectExpression,
  createObjectProperty,
  createReturnStatement,
  createStringLiteral,
  createVariableDeclaration,
  createVariableDeclarator,
  generateCode,
  getNodeLocation,
  insertAfter,
  insertBefore,
  isCallExpression,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isStringLiteral,
  isVariableDeclaration,
  parseScript,
  removeNode,
  replaceNode,
  traverseAST
} from '@/utils/ast-utils.js'
import {
  copyDir,
  copyFile,
  ensureDir,
  exists,
  getCurrentDir,
  getExtension,
  getModifiedTime,
  glob,
  isAppComponent,
  isDirectory,
  isFile,
  isNewer,
  isPageComponent,
  readDir,
  readFile,
  remove,
  scanVueFiles,
  stat,
  writeFile as writeUtilFile
} from '@/utils/file-utils.js'
import { Logger, createLogger } from '@/utils/logger.js'
import {
  canonicalPath,
  getBasename,
  getCommonParentDir,
  getComponentRelativePath,
  getCurrentDirPath,
  getCurrentFilePath,
  getDirname,
  getExtname,
  getMiniprogramPagePath,
  getOutputPath,
  getPathDepth,
  getPathSeparator,
  getRelativePath,
  isAbsolutePath,
  isComponentFile,
  isPageFile,
  isPathUnder,
  isRelativePath,
  joinPath,
  normalizePath,
  normalizePlatformPath,
  projectPath,
  projectRelativePath,
  resolveModulePath,
  resolvePath,
  toPosixPath,
  toWindowsPath
} from '@/utils/path-utils.js'

describe('OptionsValidator 与 ConfigManager', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'fmp-options-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('覆盖校验、规范化、读取器、更新、克隆、合并与摘要输出', () => {
    expect(DEFAULT_COMPILER_OPTIONS.framework).toBe('vue3')

    const valid = OptionsValidator.validate({ input: 'src', output: 'dist', appId: 'wx123456' })
    expect(valid.valid).toBe(true)

    const invalid = OptionsValidator.validate({ input: '', output: '', appId: '' })
    expect(invalid.valid).toBe(false)
    expect(invalid.errors.length).toBeGreaterThan(0)

    expect(() => new ConfigManager({ input: '', appId: '' })).toThrow('编译器选项验证失败')

    const manager = new ConfigManager({
      input: 'src-dir',
      output: 'dist-dir',
      appId: 'touristappid',
      mode: 'development'
    })
    expect(manager.getInputDir()).toBe('src-dir')
    expect(manager.getOutputDir()).toBe('dist-dir')
    expect(manager.getAppId()).toBe('touristappid')
    expect(manager.isDevelopment()).toBe(true)
    expect(manager.isProduction()).toBe(false)
    expect(manager.getFeature('scriptSetup')).toBe(true)
    expect(manager.getOptimization('sourcemap')).toBeTypeOf('boolean')
    expect(manager.getInjection()).toBeDefined()
    expect(manager.isPureMode()).toBeTypeOf('boolean')
    expect(manager.getPageInjection()).toBeDefined()
    expect(manager.getComponentInjection()).toBeDefined()
    expect(manager.getReactivityInjection()).toBeDefined()
    expect(manager.getOptions().input).toBe('src-dir')

    manager.updateOptions({ mode: 'production', optimization: { ...manager.getOptions().optimization, minify: true } })
    expect(manager.isProduction()).toBe(true)
    expect(manager.isDevelopment()).toBe(false)

    expect(() => manager.updateOptions({ appId: '' })).toThrow('选项更新失败')

    const cloned = manager.clone()
    expect(cloned.toJSON()).toBe(manager.toJSON())

    const other = new ConfigManager({ input: 'other-src', output: 'other-dist', appId: 'wx999' })
    const merged = manager.merge(other)
    expect(merged.getAppId()).toBe('wx999')
    expect(merged.getSummary()).toContain('other-src')
  })

  it('支持 JSON / 文件导入导出并对非法格式抛出明确错误', async () => {
    const manager = ConfigManager.fromJSON(
      JSON.stringify({ input: 'app-src', output: 'app-dist', appId: 'wx-json' })
    )
    expect(manager.getAppId()).toBe('wx-json')
    expect(() => ConfigManager.fromJSON('{invalid')).toThrow('配置 JSON 解析失败')

    const jsonFile = join(tempDir, 'config.json')
    const mjsFile = join(tempDir, 'config.mjs')
    const tsFile = join(tempDir, 'config.ts')
    await manager.saveToFile(jsonFile)
    await manager.saveToFile(mjsFile)
    await manager.saveToFile(tsFile)

    expect(await readFile(mjsFile)).toContain('export default')
    expect(await readFile(tsFile)).toContain("import type { CompilerOptions } from 'fuckmp'")

    const loadedJson = await ConfigManager.fromFile(jsonFile)
    expect(loadedJson.getAppId()).toBe('wx-json')

    const loadedTs = await ConfigManager.fromFile(tsFile)
    expect(loadedTs.getInputDir()).toBe('app-src')

    await expect(manager.saveToFile(join(tempDir, 'config.yaml'))).rejects.toThrow('配置文件保存失败')
    await expect(ConfigManager.fromFile(join(tempDir, 'missing.json'))).rejects.toThrow('配置文件加载失败')
  })
})

describe('CompileStats / CompileCache / ErrorCollector / CompilerUtils / PerformanceMonitor', () => {
  it('覆盖统计、缓存命中与过期淘汰、错误收集、性能监控与工具静态方法', () => {
    const stats = new CompileStats()
    expect(stats.getAverageFileSize()).toBe(0)
    expect(stats.getSlowestFile()).toBeNull()

    stats.start()
    stats.recordFile('pages/a.vue', 100, 12)
    stats.recordFile('pages/b.vue', 300, 48)
    stats.end()

    expect(stats.getTotalTime()).toBeGreaterThanOrEqual(0)
    expect(stats.getAverageFileSize()).toBe(200)
    expect(stats.getSlowestFile()).toEqual({ file: 'pages/b.vue', time: 48 })
    expect(stats.generateReport()).toContain('pages/b.vue')

    let now = 1_000
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const cache = new CompileCache<string>(100)
      expect(cache.get('a.vue', 'h1')).toBeNull()
      cache.set('a.vue', 'h1', 'compiled-a')
      cache.set('b.vue', 'h2', 'compiled-b')
      expect(cache.size()).toBe(2)
      expect(cache.get('a.vue', 'h1')).toBe('compiled-a')
      // hash 不匹配应删除旧缓存
      expect(cache.get('a.vue', 'h-changed')).toBeNull()
      expect(cache.size()).toBe(1)

      // 超时淘汰
      cache.set('c.vue', 'h3', 'compiled-c')
      now = 1_250
      expect(cache.get('b.vue', 'h2')).toBeNull()
      cache.set('d.vue', 'h4', 'compiled-d')
      now = 1_500
      cache.cleanup()
      expect(cache.size()).toBe(0)

      cache.set('e.vue', 'h5', 'compiled-e')
      cache.clear()
      expect(cache.size()).toBe(0)
    } finally {
      dateSpy.mockRestore()
    }

    const collector = new ErrorCollector()
    expect(collector.generateReport()).toBeDefined()
    collector.addError('a.vue', new Error('syntax err'))
    collector.addError('b.vue', new Error('type err'))
    expect(collector.getErrors()).toHaveLength(2)
    expect(collector.getFileErrors('a.vue').map(err => err.message)).toEqual(['syntax err'])
    expect(collector.generateReport()).toContain('syntax err')
    collector.clear()
    expect(collector.getErrors()).toEqual([])

    const hash = CompilerUtils.generateHash('hello')
    expect(hash).toHaveLength(6)
    expect(CompilerUtils.formatFileSize(512)).toContain('B')
    expect(CompilerUtils.formatFileSize(2048)).toContain('KB')
    expect(CompilerUtils.formatTime(50)).toContain('ms')
    expect(CompilerUtils.formatTime(2500)).toContain('s')
    expect(CompilerUtils.validateFilePath('pages/index.vue')).toBe(true)
    expect(CompilerUtils.getRelativePath('/a/b', '/a/b/c.vue')).toBe('c.vue')

    const r1 = CompilerUtils.createCompileResult()
    r1.success.push('a.vue')
    r1.stats.total = 1
    r1.stats.success = 1
    const r2 = CompilerUtils.createCompileResult()
    r2.errors.push({ file: 'b.vue', message: 'bad' })
    r2.stats.total = 1
    r2.stats.failed = 1
    const merged = CompilerUtils.mergeCompileResults([r1, r2])
    expect(merged.stats.total).toBe(2)
    expect(merged.success).toEqual(['a.vue'])
    expect(merged.errors).toHaveLength(1)

    const monitor = new PerformanceMonitor()
    monitor.mark('start')
    monitor.mark('end')
    expect(monitor.measure('compile', 'start', 'end')).toBeGreaterThanOrEqual(0)
    expect(monitor.generateReport()).toContain('compile')
    monitor.clear()
  })
})

describe('path-utils / file-utils / ast-utils / logger / build-diagnostics', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'fmp-utils-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('覆盖 path-utils 全部路径与符号链接规范化函数', async () => {
    expect(normalizePath('a\\b\\c.vue')).toBe('a/b/c.vue')
    expect(toPosixPath('a\\b\\c')).toBe('a/b/c')
    expect(toWindowsPath('a/b/c')).toBe('a\\b\\c')
    expect(resolvePath('/root', 'sub')).toBe('/root/sub')
    expect(getRelativePath('/root/a', '/root/a/b/c.vue')).toBe('b/c.vue')
    expect(getDirname('/root/a/c.vue')).toBe('/root/a')
    expect(getBasename('/root/a/c.vue', '.vue')).toBe('c')
    expect(getExtname('/root/a/c.vue')).toBe('.vue')
    expect(joinPath('a', 'b', 'c')).toBe(join('a', 'b', 'c'))
    expect(normalizePlatformPath('a/b/../c')).toBe(join('a', 'c'))
    expect(getPathSeparator()).toBeTruthy()

    const fileUrl = pathToFileURL(join(tempDir, 'sample.ts')).href
    expect(getCurrentFilePath(fileUrl)).toBe(join(tempDir, 'sample.ts'))
    expect(getCurrentDirPath(fileUrl)).toBe(tempDir)
    expect(getCurrentDir(fileUrl)).toBe(tempDir)

    expect(isAbsolutePath('/abs/path')).toBe(true)
    expect(isRelativePath('rel/path')).toBe(true)

    const realRoot = join(tempDir, 'real-project')
    const linkRoot = join(tempDir, 'link-project')
    await mkdir(join(realRoot, 'pages'), { recursive: true })
    await symlink(realRoot, linkRoot)
    const missingInsideLink = join(linkRoot, 'pages/new-page.vue')
    expect(canonicalPath(missingInsideLink)).toBe(join(canonicalPath(realRoot), 'pages/new-page.vue'))
    expect(projectRelativePath(linkRoot, join(realRoot, 'pages/new-page.vue'))).toBe(join('pages', 'new-page.vue'))
    expect(projectPath(linkRoot, join(realRoot, 'pages/new-page.vue'))).toBe(join(linkRoot, 'pages/new-page.vue'))
    expect(projectPath(linkRoot, '/outside/other.vue')).toBe('/outside/other.vue')

    expect(getOutputPath(join(realRoot, 'pages/new-page.vue'), linkRoot, join(tempDir, 'out'), '.wxml'))
      .toBe(join(tempDir, 'out/pages/new-page.wxml'))
    expect(getMiniprogramPagePath('/app/src/pages/home/index.vue', '/app/src')).toBe('pages/home/index')
    expect(isPageFile('/app/src/pages/home.vue')).toBe(true)
    expect(isPageFile('/app/src/components/card.vue')).toBe(false)
    expect(isComponentFile('/app/src/components/card.vue')).toBe(true)
    expect(isComponentFile('/app/src/pages/home.vue')).toBe(false)
    expect(
      getComponentRelativePath('/app/src/components/ui/card.vue', '/app/src/pages/home/index.vue', '/app/src/components')
    ).toBe('../../components/ui/card')

    expect(resolveModulePath('./helper.ts', '/app/src/pages/index.vue')).toBe('/app/src/pages/helper.ts')
    expect(resolveModulePath('/abs/mod.ts', '/app/src/pages/index.vue')).toBe('/abs/mod.ts')
    expect(resolveModulePath('vue', '/app/src/pages/index.vue')).toBe('vue')

    expect(getPathDepth('/a/b/c')).toBe(3)
    expect(isPathUnder('/a/b/c.vue', '/a/b')).toBe(true)
    expect(isPathUnder('/a/other/c.vue', '/a/b')).toBe(false)
    expect(getCommonParentDir('app/src/pages/a.vue', 'app/src/components/b.vue')).toBe('app/src')
    expect(getCommonParentDir('/app/src/pages/a.vue', '/app/src/components/b.vue')).toBe('')
  })

  it('覆盖 file-utils 文件读写、复制、扫描过滤与时间戳比较', async () => {
    const srcDir = join(tempDir, 'src')
    const pageVue = join(srcDir, 'pages/index.vue')
    const ignoredFile = join(srcDir, 'pages/_draft.vue')
    const ignoredDirFile = join(srcDir, '_internal/helper.vue')

    await ensureDir(srcDir)
    await writeUtilFile(pageVue, '<template><view /></template>')
    await writeUtilFile(ignoredFile, '<template><view /></template>')
    await writeUtilFile(ignoredDirFile, '<template><view /></template>')

    expect(await exists(pageVue)).toBe(true)
    expect(await exists(join(srcDir, 'nope.vue'))).toBe(false)
    expect(await isDirectory(srcDir)).toBe(true)
    expect(await isDirectory(join(srcDir, 'nope'))).toBe(false)
    expect(await isFile(pageVue)).toBe(true)
    expect(await isFile(join(srcDir, 'nope.vue'))).toBe(false)
    expect((await stat(pageVue)).isFile()).toBe(true)
    expect(await readDir(srcDir)).toContain('pages')
    expect(getExtension(pageVue)).toBe('.vue')
    expect(isPageComponent(pageVue)).toBe(true)
    expect(isAppComponent(join(srcDir, 'app.vue'))).toBe(true)
    expect(isAppComponent(pageVue)).toBe(false)

    const scanned = await scanVueFiles(srcDir)
    expect(scanned).toEqual([pageVue])
    expect((await glob('**/*.vue', { cwd: srcDir })).length).toBe(3)

    const copiedFile = join(tempDir, 'copied/index.vue')
    await copyFile(pageVue, copiedFile)
    expect(await readFile(copiedFile)).toContain('<view />')

    const copiedDir = join(tempDir, 'copied-dir')
    await copyDir(srcDir, copiedDir)
    expect(await exists(join(copiedDir, 'pages/index.vue'))).toBe(true)

    expect(await getModifiedTime(pageVue)).toBeGreaterThan(0)
    expect(await getModifiedTime(join(tempDir, 'missing.txt'))).toBe(0)
    expect(await isNewer(pageVue, join(tempDir, 'missing-target.txt'))).toBe(true)
    expect(typeof (await isNewer(pageVue, copiedFile))).toBe('boolean')

    await remove(copiedDir)
    expect(await exists(copiedDir)).toBe(false)
  })

  it('覆盖 ast-utils 节点构造、类型守卫与遍历增删改操作', () => {
    const ast = parseScript(`
      import { ref } from 'vue'
      export function greet(name: string) {
        const count = ref(1)
        return name
      }
    `)

    let sawImport = false
    let sawExport = false
    let sawFn = false
    let sawVar = false
    let sawCall = false

    traverseAST(ast, {
      Program(programPath) {
        for (const stmt of programPath.node.body) {
          if (isImportDeclaration(stmt)) sawImport = true
          if (isExportDeclaration(stmt)) sawExport = true
        }
      },
      FunctionDeclaration(fnPath) {
        if (isFunctionDeclaration(fnPath.node)) sawFn = true
        expect(getNodeLocation(fnPath.node)).toMatch(/^\d+:\d+-\d+:\d+$/)
      },
      VariableDeclaration(varPath) {
        if (isVariableDeclaration(varPath.node)) sawVar = true
        const firstDecl = varPath.node.declarations[0]
        if (!firstDecl || !t.isIdentifier(firstDecl.id, { name: 'count' })) return
        insertBefore(
          varPath,
          createVariableDeclaration('let', [
            createVariableDeclarator(createIdentifier('extraFlag'), createBooleanLiteral(true))
          ])
        )
        insertAfter(
          varPath,
          createExpressionStatement(
            createCallExpression(
              createMemberExpression(createIdentifier('console'), createIdentifier('log')),
              [createStringLiteral('ok'), createNumericLiteral(42)]
            )
          )
        )
        varPath.skip()
      },
      CallExpression(callPath) {
        if (isCallExpression(callPath.node)) sawCall = true
      },
      ReturnStatement(retPath) {
        const obj = createObjectExpression([
          createObjectProperty(createIdentifier('items'), createArrayExpression([createStringLiteral('x')])),
          createObjectProperty(
            createIdentifier('fn'),
            createArrowFunctionExpression([createIdentifier('v')], createIdentifier('v'))
          ),
          createObjectProperty(
            createIdentifier('classic'),
            createFunctionExpression(
              [createIdentifier('x')],
              createBlockStatement([createReturnStatement(createIdentifier('x'))])
            )
          )
        ])
        replaceNode(retPath, createReturnStatement(cloneNode(obj)))
        retPath.skip()
      }
    })

    expect(sawImport && sawExport && sawFn && sawVar && sawCall).toBe(true)
    const syntheticId = createIdentifier('demo')
    const syntheticStr = createStringLiteral('str')
    expect(isIdentifier(syntheticId)).toBe(true)
    expect(isStringLiteral(syntheticStr)).toBe(true)
    expect(getNodeLocation(syntheticId)).toBe('unknown')

    // 测试 removeNode
    const removableAst = parseScript('const dropMe = 1; const keepMe = 2;')
    traverseAST(removableAst, {
      VariableDeclaration(path) {
        const decl = path.node.declarations[0]
        if (decl && t.isIdentifier(decl.id, { name: 'dropMe' })) {
          removeNode(path)
        }
      }
    })
    const generatedRemovable = generateCode(removableAst).code
    expect(generatedRemovable).not.toContain('dropMe')
    expect(generatedRemovable).toContain('keepMe')
    expect(generateCode(ast).code).toContain('console.log')
  })

  it('覆盖 Logger 分级过滤与子日志器以及 build-diagnostics 全部分支', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const log = createLogger('TestPrefix', 'debug')
      expect(log).toBeInstanceOf(Logger)
      expect(log.getLevel()).toBe('debug')
      log.setPrefix('Updated')
      log.debug('d')
      log.info('i')
      log.success('s')
      log.warn('w')
      log.error('e', new Error('boom'))

      log.setLevel('error')
      const beforeCount = logSpy.mock.calls.length
      log.debug('skip')
      log.info('skip')
      log.success('skip')
      log.warn('skip')
      expect(logSpy.mock.calls.length).toBe(beforeCount)

      const child = log.child('Sub')
      expect(child.getLevel()).toBe('error')
    } finally {
      logSpy.mockRestore()
      warnSpy.mockRestore()
      errSpy.mockRestore()
    }

    expect(createBuildFailureDiagnostics([])).toEqual([])

    const allDiagnostics = createBuildFailureDiagnostics([
      { file: 'input', message: 'ENOENT: input dir not found' },
      { file: 'output', message: 'EACCES: output permission denied' },
      { file: 'pages/a.vue', message: '明确降级: KeepAlive 与 watch 不支持' },
      { file: 'project.config.json', message: 'AppID 不合法, WECHAT_IDE_CLI error' },
      { file: 'pages/b.vue', message: 'SFC 验证失败: Unexpected token in script setup' }
    ])
    expect(allDiagnostics.length).toBe(7)

    const fallbackDiagnostics = createBuildFailureDiagnostics([
      { file: 'unknown.file', message: 'custom unexpected failure' }
    ])
    expect(fallbackDiagnostics).toEqual([
      '使用 --verbose 复跑构建，定位首个失败文件，并按 docs/migration-guide.md 的验证清单逐项排查。'
    ])
  })
})
