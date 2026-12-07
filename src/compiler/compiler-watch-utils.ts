/**
 * 编译器监听模式辅助函数。
 */

import { logger } from '@/utils/index.js'
import { resolve, sep } from 'node:path'
import type { CompilerWxs } from './compiler-wxs.js'
import type { AppRuntimeRecord } from './compiler-runtime-utils.js'

export interface SetupDependencyConsumer {
  file: string
  dependencies: Set<string>
}

export function recordFailedSetupConsumer(consumers: Map<string, SetupDependencyConsumer>, outputSource: string,
  file: string, dependencies: Set<string>): void {
  if (!dependencies.size) return
  consumers.get(outputSource)?.dependencies.forEach(dependency => dependencies.add(dependency))
  consumers.set(outputSource, { file, dependencies })
}

/** 监听模式需要调用的编译器最小接口。 */
export interface CompilerWatchHost {
  /** 编译单个 Vue 源文件。 */
  compileFile(filePath: string, outputSource?: string): Promise<void>
  /** 刷新 app/runtime/project 等依赖全局状态的输出。 */
  refreshProjectOutputs(): Promise<void>
  /** 移除源文件状态并清理对应生成产物。 */
  removeSourceFile(filePath: string): Promise<string[]>
  setupModuleRecords?(): AppRuntimeRecord[]
  failedSetupConsumers?(): ReadonlyMap<string, SetupDependencyConsumer>
}

/** 编译器监听模式事件处理器集合。 */
export interface CompilerWatchHandlers {
  /** 处理已有文件变更。 */
  change(filePath: string): Promise<void>
  /** 处理新增 Vue 文件。 */
  add(filePath: string): Promise<void>
  /** 处理 Vue 文件删除。 */
  unlink(filePath: string): Promise<void>
}

/** 监听模式 chokidar 配置。 */
export interface CompilerWatchOptions {
  /** 忽略无需监听的路径。 */
  ignored: RegExp
  /** 保持监听进程常驻。 */
  persistent: boolean
}

/**
 * 构造监听 Vue SFC 的 glob pattern。
 */
export function createVueFileWatchPattern(inputRoot: string): string {
  return `${inputRoot}/**/*.vue`
}

/**
 * 构造与旧 compiler.watch 行为一致的 chokidar options。
 */
export function createVueFileWatchOptions(): CompilerWatchOptions {
  return {
    ignored: /node_modules/,
    persistent: true
  }
}

/**
 * 创建 compiler watch 事件处理器。
 */
export function createCompilerWatchHandlers(host: CompilerWatchHost): CompilerWatchHandlers {
  return {
    change: filePath => handleCompileWatchEvent({
      startMessage: `文件变更: ${filePath}`,
      successMessage: `文件重新编译完成: ${filePath}`,
      errorMessage: `文件重新编译失败: ${filePath}`,
      run: async () => {
        await host.compileFile(filePath)
        await host.refreshProjectOutputs()
      }
    }),
    add: filePath => handleCompileWatchEvent({
      startMessage: `新增文件: ${filePath}`,
      successMessage: `新文件编译完成: ${filePath}`,
      errorMessage: `新文件编译失败: ${filePath}`,
      run: async () => {
        await host.compileFile(filePath)
        await host.refreshProjectOutputs()
      }
    }),
    unlink: filePath => handleCompileWatchEvent({
      startMessage: `删除文件: ${filePath}`,
      errorMessage: `清理输出产物失败: ${filePath}`,
      run: async () => {
        const removedFiles = await host.removeSourceFile(filePath)
        logger.success(`已清理输出产物: ${removedFiles.length} 个`)
      }
    })
  }
}

export async function watchCompiler(input: string, output: string, wxs: CompilerWxs, host: CompilerWatchHost) {
  const inputRoot = resolve(input)
  const outputRoot = resolve(output)
  const options = createVueFileWatchOptions()
  const ignored = outputRoot.startsWith(inputRoot + sep) ? [options.ignored, (file: string) => {
    const path = resolve(file)
    return path === outputRoot || path.startsWith(outputRoot + sep)
  }] : options.ignored

  logger.info('启动监听模式')
  const { watch } = await import('chokidar')
  const watcher = watch(
    [createVueFileWatchPattern(input), `${input}/**/*.[wW][xX][sS]`],
    { ...options, ignored }
  )
  const handlers = createCompilerWatchHandlers(host)
  const modules = watch([], { ...options, ignoreInitial: true })
  const close = watcher.close.bind(watcher)
  watcher.close = async () => { await Promise.all([close(), modules.close()]) }
  let moduleConsumers = new Map<string, Map<string, string>>()

  function syncSetupModules() {
    const next = new Map<string, Map<string, string>>()
    function register(outputSource: string, file: string, dependencies: Iterable<string>) {
      for (const dependency of dependencies) {
        const source = resolve(dependency)
        let consumers = next.get(source)
        if (!consumers) next.set(source, consumers = new Map())
        consumers.set(outputSource, file)
      }
    }
    for (const { context, setupModule, composableDependencies } of host.setupModuleRecords?.() ?? []) {
      if (!context) continue
      const outputSource = setupModule?.outputSource ?? composableDependencies?.outputSource
      if (!outputSource) continue
      register(outputSource, context.filename, [...(setupModule?.dependencies ?? []), ...(composableDependencies?.sources ?? [])])
    }
    for (const [outputSource, { file, dependencies }] of host.failedSetupConsumers?.() ?? []) {
      register(outputSource, file, dependencies)
    }
    for (const source of next.keys()) if (!moduleConsumers.has(source)) modules.add(source)
    for (const source of moduleConsumers.keys()) if (!next.has(source)) void modules.unwatch(source)
    moduleConsumers = next
  }

  let ready = false
  let pending = new Promise<void>(resolve => watcher.once('ready', () => {
    ready = true
    resolve()
  }))
  function enqueue(file: string, run: () => Promise<void>) {
    pending = pending.then(async () => {
      try {
        await run()
      } finally {
        syncSetupModules()
      }
    }).catch(error => logger.error(`监听文件变更处理失败: ${file}`, error as Error))
  }
  watcher.on('all', (event, file) => {
    if (event !== 'add' && event !== 'change' && event !== 'unlink') return
    const isWxs = /\.wxs$/i.test(file)
    if (isWxs && event === 'add' && !ready) return
    enqueue(file, () => isWxs
      ? handleWxsChange(file, event === 'unlink', input, output, wxs, host)
      : handlers[event](file))
  })
  modules.on('all', (event, file) => {
    if (event !== 'add' && event !== 'change' && event !== 'unlink') return
    enqueue(file, async () => {
      const consumers = moduleConsumers.get(resolve(file))
      if (!consumers) return
      let compiled = false
      for (const [outputSource, importer] of consumers) {
        try {
          await host.compileFile(importer, outputSource)
          compiled = true
        } catch {
          // 编译器已记录诊断，继续处理其他引用方。
        }
      }
      if (compiled) {
        await host.refreshProjectOutputs()
        logger.success(`setup 模块引用方重新编译完成: ${file}`)
      }
    })
  })

  syncSetupModules()
  logger.info('监听模式已启动，等待文件变更...')
  return watcher
}

async function handleWxsChange(file: string, deleted: boolean, input: string, output: string, wxs: CompilerWxs, host: CompilerWatchHost) {
  const source = resolve(file)
  if (deleted) await wxs.removeSourceFile(source, input, output)

  let compiled = false
  for (const [outputSource, { file }] of wxs.getConsumers(source)) {
    try {
      await host.compileFile(file, outputSource)
      compiled = true
    } catch {
      // 编译器已记录诊断，继续处理其他引用方。
    }
  }
  if (compiled) {
    await host.refreshProjectOutputs()
    logger.success(`WXS 引用方重新编译完成: ${file}`)
  }
}

interface CompileWatchEventOptions {
  startMessage: string
  successMessage?: string
  errorMessage: string
  run(): Promise<void>
}

/**
 * 执行单次 watch 事件，保持旧策略：记录失败但不向 chokidar 抛出异常。
 */
async function handleCompileWatchEvent(options: CompileWatchEventOptions): Promise<void> {
  logger.info(options.startMessage)

  try {
    await options.run()

    if (options.successMessage) {
      logger.success(options.successMessage)
    }
  } catch (error) {
    logger.error(options.errorMessage, error as Error)
  }
}
