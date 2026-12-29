import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompilerWxs } from '@/compiler/compiler-wxs.js'
import type { AppRuntimeRecord } from '@/compiler/compiler-runtime-utils.js'
import {
  createCompilerWatchHandlers,
  createSetupDependencyConsumer,
  createVueFileWatchOptions,
  createVueFileWatchPattern,
  recordFailedSetupConsumer,
  watchCompiler,
  type CompilerWatchHost,
  type SetupDependencyConsumer
} from '@/compiler/compiler-watch-utils.js'

class FakeChokidarWatcher extends EventEmitter {
  readonly added: string[] = []
  readonly unwatched: string[] = []
  closed = false

  constructor(
    readonly target: string | string[],
    readonly options: Record<string, unknown>
  ) {
    super()
  }

  add(file: string) {
    this.added.push(file)
    return this
  }

  async unwatch(file: string) {
    this.unwatched.push(file)
  }

  async close() {
    this.closed = true
  }
}

const watchRegistry = vi.hoisted(() => ({
  instances: [] as FakeChokidarWatcher[]
}))

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('chokidar', () => ({
  watch: vi.fn((target: string | string[], options: Record<string, unknown>) => {
    const instance = new FakeChokidarWatcher(target, options)
    watchRegistry.instances.push(instance)
    return instance
  })
}))

vi.mock('@/utils/index.js', async () => {
  const actual = await vi.importActual<typeof import('@/utils/index.js')>('@/utils/index.js')
  return {
    ...actual,
    logger: loggerMock
  }
})

describe('compiler watch utils', () => {
  let tempDirs: string[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    watchRegistry.instances.length = 0
    tempDirs = []
  })

  afterEach(async () => {
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  async function makeTempDir(prefix = 'fmp-watch-unit-') {
    const dir = await mkdtemp(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  it('构造与旧 watch 逻辑一致的 Vue 文件监听配置', () => {
    expect(createVueFileWatchPattern('/project/src')).toBe('/project/src/**/*.vue')

    const options = createVueFileWatchOptions()
    expect(options.persistent).toBe(true)
    expect(options.ignored.test('/project/node_modules/pkg/index.vue')).toBe(true)
    expect(options.ignored.test('/project/src/pages/index.vue')).toBe(false)
  })

  it('跟踪已解析与缺失的 setup 依赖并合并失败消费者记录', () => {
    const consumer = createSetupDependencyConsumer('/project/src/pages/index.vue')
    consumer.track('/project/src/composables/useCounter.ts')
    consumer.track('/project/src/composables/useMissing.ts', true)

    expect([...consumer.dependencies]).toEqual(['/project/src/composables/useCounter.ts'])
    expect([...consumer.missing]).toEqual(['/project/src/composables/useMissing.ts'])

    const map = new Map<string, SetupDependencyConsumer>()
    recordFailedSetupConsumer(map, 'pages/empty', {
      file: '/project/src/pages/empty.vue',
      dependencies: new Set(),
      missing: new Set()
    })
    expect(map.size).toBe(0)

    recordFailedSetupConsumer(map, 'pages/index', {
      file: '/project/src/pages/index.vue',
      dependencies: new Set(['/project/src/composables/prev.ts']),
      missing: new Set()
    })
    recordFailedSetupConsumer(map, 'pages/index', consumer)

    const merged = map.get('pages/index')!
    expect([...merged.dependencies].sort()).toEqual([
      '/project/src/composables/prev.ts',
      '/project/src/composables/useCounter.ts'
    ])
    expect([...merged.missing]).toEqual(['/project/src/composables/useMissing.ts'])
  })

  it('change 事件先编译文件，成功后刷新项目级输出并触发回调', async () => {
    const calls: string[] = []
    const host = createHost(calls)
    const afterCompile = vi.fn(() => {
      calls.push('after')
    })
    const handlers = createCompilerWatchHandlers(host, afterCompile)

    await handlers.change('pages/index.vue')

    expect(calls).toEqual(['compile:pages/index.vue', 'refresh', 'after'])
    expect(loggerMock.info).toHaveBeenCalledWith('文件变更: pages/index.vue')
    expect(loggerMock.success).toHaveBeenCalledWith('文件重新编译完成: pages/index.vue')
  })

  it('add 事件复用新增文件成功日志并刷新项目级输出', async () => {
    const calls: string[] = []
    const host = createHost(calls)
    const handlers = createCompilerWatchHandlers(host)

    await handlers.add('components/card.vue')

    expect(calls).toEqual(['compile:components/card.vue', 'refresh'])
    expect(loggerMock.info).toHaveBeenCalledWith('新增文件: components/card.vue')
    expect(loggerMock.success).toHaveBeenCalledWith('新文件编译完成: components/card.vue')
  })

  it('unlink 事件委托 removeSourceFile，避免重复刷新项目级输出', async () => {
    const calls: string[] = []
    const host = createHost(calls, ['pages/index.js', 'pages/index.wxml'])
    const handlers = createCompilerWatchHandlers(host)

    await handlers.unlink('pages/index.vue')

    expect(calls).toEqual(['remove:pages/index.vue'])
    expect(loggerMock.info).toHaveBeenCalledWith('删除文件: pages/index.vue')
    expect(loggerMock.success).toHaveBeenCalledWith('已清理输出产物: 2 个')
  })

  it('事件处理失败时记录错误且不向 watcher 抛出异常', async () => {
    const error = new Error('compile failed')
    const host: CompilerWatchHost = {
      compileFile: vi.fn(async () => {
        throw error
      }),
      refreshProjectOutputs: vi.fn(),
      removeSourceFile: vi.fn(async () => [])
    }
    const handlers = createCompilerWatchHandlers(host)

    await expect(handlers.change('broken.vue')).resolves.toBeUndefined()

    expect(host.refreshProjectOutputs).not.toHaveBeenCalled()
    expect(loggerMock.error).toHaveBeenCalledWith('文件重新编译失败: broken.vue', error)
  })

  it('watchCompiler 处理输出子目录忽略谓词、错误事件、未变化源码去重与 WXS 生命周期', async () => {
    const root = await makeTempDir()
    const realInput = join(root, 'real-src')
    const symlinkInput = join(root, 'link-src')
    const nestedOutput = join(realInput, 'dist')
    await mkdir(join(realInput, 'pages'), { recursive: true })
    await symlink(realInput, symlinkInput)

    const vueFile = join(realInput, 'pages/index.vue')
    const symlinkVueFile = join(symlinkInput, 'pages/index.vue')
    const wxsFile = join(realInput, 'pages/fmt.wxs')
    await writeFile(vueFile, '<template><view>v1</view></template>')
    await writeFile(wxsFile, 'module.exports = { v: 1 }')

    const calls: string[] = []
    const sourceMap = new Map<string, string>([[symlinkVueFile, '<template><view>v1</view></template>']])
    const wxsConsumers = new Map([
      ['pages/broken', { file: join(realInput, 'pages/broken.vue') }],
      ['pages/index', { file: vueFile }]
    ])
    const wxsMock = {
      removeSourceFile: vi.fn(async (source: string) => {
        calls.push(`wxs-remove:${source}`)
      }),
      getConsumers: vi.fn(() => wxsConsumers)
    } as unknown as CompilerWxs

    const host: CompilerWatchHost = {
      compileFile: vi.fn(async (filePath: string, outputSource?: string) => {
        if (filePath.endsWith('broken.vue')) throw new Error('broken consumer')
        calls.push(outputSource ? `compile:${filePath}->${outputSource}` : `compile:${filePath}`)
      }),
      refreshProjectOutputs: vi.fn(async () => {
        calls.push('refresh')
      }),
      removeSourceFile: vi.fn(async (filePath: string) => {
        calls.push(`remove:${filePath}`)
        return ['pages/index.js']
      }),
      sourceFiles: () => sourceMap
    }

    const watcher = await watchCompiler(realInput, nestedOutput, wxsMock, host)
    const [sourceWatcher, moduleWatcher] = watchRegistry.instances
    expect(sourceWatcher).toBeDefined()
    expect(moduleWatcher).toBeDefined()

    // 验证 ignored 谓词：过滤嵌套 output 目录与非 .vue/.wxs 普通文件
    const ignoredList = sourceWatcher!.options.ignored as Array<RegExp | ((file: string, stats?: Stats) => boolean)>
    expect(ignoredList).toHaveLength(3)
    const outputFilter = ignoredList[1] as (file: string) => boolean
    const extFilter = ignoredList[2] as (file: string, stats?: Stats) => boolean
    expect(outputFilter(nestedOutput)).toBe(true)
    expect(outputFilter(join(nestedOutput, 'app.js'))).toBe(true)
    expect(outputFilter(vueFile)).toBe(false)
    const fileStats = { isFile: () => true } as Stats
    expect(extFilter(join(realInput, 'README.md'), fileStats)).toBe(true)
    expect(extFilter(vueFile, fileStats)).toBe(false)
    expect(extFilter(wxsFile, fileStats)).toBe(false)

    // 验证错误事件被捕获为告警而不崩溃
    sourceWatcher!.emit('error', new Error('EMFILE simulated'))
    moduleWatcher!.emit('error', 'raw watch string error')
    expect(loggerMock.warn).toHaveBeenCalledWith('文件监听告警: EMFILE simulated')
    expect(loggerMock.warn).toHaveBeenCalledWith('文件监听告警: raw watch string error')

    // ready 前的 WXS add 仅记录初始 revision，不触发重编译；无关事件/后缀被忽略
    sourceWatcher!.emit('all', 'addDir', realInput)
    sourceWatcher!.emit('all', 'add', join(realInput, 'notes.txt'))
    sourceWatcher!.emit('all', 'add', wxsFile)
    sourceWatcher!.emit('ready')
    await flushAsyncQueue()
    expect(calls).toEqual([])

    // WXS 内容未变（revision 相同）时跳过重编译
    sourceWatcher!.emit('all', 'change', wxsFile)
    await flushAsyncQueue()
    expect(calls).toEqual([])

    // WXS 修改后重编译消费者（容忍单个失败消费者）并刷新项目输出
    await writeFile(wxsFile, 'module.exports = { v: 22 }')
    sourceWatcher!.emit('all', 'change', wxsFile)
    await flushAsyncQueue()
    expect(calls).toEqual([`compile:${vueFile}->pages/index`, 'refresh'])
    calls.length = 0

    // WXS 删除后清理产物并重编译消费者
    await unlink(wxsFile)
    sourceWatcher!.emit('all', 'unlink', wxsFile)
    await flushAsyncQueue()
    expect(calls).toEqual([`wxs-remove:${wxsFile}`, `compile:${vueFile}->pages/index`, 'refresh'])
    calls.length = 0

    // Vue 文件内容未变（通过符号链接 canonicalPath 命中上次源码）时跳过假 change
    sourceWatcher!.emit('all', 'change', vueFile)
    await flushAsyncQueue()
    expect(calls).toEqual([])

    // Vue 文件真实变更、新增与删除
    await writeFile(vueFile, '<template><view>v2</view></template>')
    sourceWatcher!.emit('all', 'change', vueFile)
    sourceWatcher!.emit('all', 'add', join(realInput, 'pages/about.vue'))
    sourceWatcher!.emit('all', 'unlink', vueFile)
    await flushAsyncQueue()
    expect(calls).toEqual([
      `compile:${vueFile}`,
      'refresh',
      `compile:${join(realInput, 'pages/about.vue')}`,
      'refresh',
      `remove:${vueFile}`
    ])

    await watcher.close()
    expect(sourceWatcher!.closed).toBe(true)
    expect(moduleWatcher!.closed).toBe(true)
  })

  it('watchCompiler 同步 setup 模块与缺失依赖恢复，并在依赖移除后取消监听', async () => {
    const root = await makeTempDir('fmp-watch-setup-')
    const input = join(root, 'src')
    const output = join(root, 'out')
    await mkdir(join(input, 'pages'), { recursive: true })
    await mkdir(join(input, 'composables'), { recursive: true })

    const pageFile = join(input, 'pages/index.vue')
    const depA = join(input, 'composables/useA.ts')
    const depMissing = join(input, 'composables/useRecovered.ts')
    await writeFile(pageFile, '<template><view /></template>')
    await writeFile(depA, 'export const a = 1')

    let activeRecords: AppRuntimeRecord[] = [
      {
        context: { filename: pageFile } as AppRuntimeRecord['context'],
        setupModule: { outputSource: 'pages/index', dependencies: [depA] },
        composableDependencies: { outputSource: 'pages/index', sources: [] }
      } as unknown as AppRuntimeRecord
    ]
    const failedConsumers = new Map<string, SetupDependencyConsumer>([
      [
        'pages/index',
        {
          file: pageFile,
          dependencies: new Set([depA]),
          missing: new Set([depMissing])
        }
      ]
    ])

    const calls: string[] = []
    let recoverOnNextCompile = false
    const host: CompilerWatchHost = {
      compileFile: vi.fn(async (filePath: string, outputSource?: string) => {
        if (recoverOnNextCompile && outputSource) {
          failedConsumers.delete(outputSource)
        }
        calls.push(`compile:${filePath}->${outputSource ?? ''}`)
      }),
      refreshProjectOutputs: vi.fn(async () => {
        calls.push('refresh')
      }),
      removeSourceFile: vi.fn(async () => []),
      setupModuleRecords: () => activeRecords,
      failedSetupConsumers: () => failedConsumers
    }
    const wxsMock = {
      removeSourceFile: vi.fn(),
      getConsumers: vi.fn(() => new Map())
    } as unknown as CompilerWxs

    const watcher = await watchCompiler(input, output, wxsMock, host)
    const [sourceWatcher, moduleWatcher] = watchRegistry.instances
    sourceWatcher!.emit('ready')
    await flushAsyncQueue()

    expect(moduleWatcher!.added).toContain(depA)

    // 未修改 revision 的模块 change 不触发重编译
    moduleWatcher!.emit('all', 'change', depA)
    await flushAsyncQueue()
    expect(calls).toEqual([])

    // 创建缺失依赖文件，等待 200ms 轮询恢复定时器自动触发重编译并清理失败消费者表
    recoverOnNextCompile = true
    await writeFile(depMissing, 'export const recovered = true')
    await vi.waitFor(
      () => {
        expect(calls).toEqual([`compile:${pageFile}->pages/index`, 'refresh'])
      },
      { timeout: 2000, interval: 25 }
    )
    calls.length = 0

    // 修改已监听的 setup 依赖并移除旧依赖记录后触发 unwatch
    await writeFile(depA, 'export const a = 222')
    activeRecords = []
    moduleWatcher!.emit('all', 'change', depA)
    await flushAsyncQueue()
    expect(calls).toEqual([`compile:${pageFile}->pages/index`, 'refresh'])
    expect(moduleWatcher!.unwatched).toContain(depA)

    await watcher.close()
  })
})

async function flushAsyncQueue() {
  for (let i = 0; i < 6; i++) {
    await new Promise(resolveTick => setTimeout(resolveTick, 25))
  }
}

function createHost(calls: string[], removedFiles: string[] = []): CompilerWatchHost {
  return {
    compileFile: vi.fn(async (filePath: string) => {
      calls.push(`compile:${filePath}`)
    }),
    refreshProjectOutputs: vi.fn(async () => {
      calls.push('refresh')
    }),
    removeSourceFile: vi.fn(async (filePath: string) => {
      calls.push(`remove:${filePath}`)
      return removedFiles
    })
  }
}
