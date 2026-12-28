/**
 * 单一冻结项目配置加载与解析器。
 *
 * 统一收敛编译器选项（CompilerOptions）与小程序项目配置（UserConfig），
 * 每次编译仅执行一次磁盘配置发现与解析，并输出深度冻结（Object.freeze）的只读配置快照。
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, resolve } from 'node:path'
import { Script, createContext } from 'node:vm'
import { transformSync } from 'esbuild'
import {
  DEFAULT_COMPILER_OPTIONS,
  normalizeCompilerOptions,
  validateCompilerOptions
} from '@/compiler/compiler-options-utils.js'
import type { CompilerOptions } from '@/types/compiler.js'
import { logger } from '@/utils/index.js'
import type { UserConfig } from './user-config-types.js'
import {
  createDefaultUserConfig,
  normalizeJavaScriptConfigSource,
  normalizeUserConfigExport
} from './user-config-utils.js'

/** 支持的项目配置文件查找优先级（从高到低）。 */
export const PROJECT_CONFIG_FILES = Object.freeze([
  'fuckmp.config.ts',
  'fuckmp.config.mts',
  'fuckmp.config.js',
  'fuckmp.config.mjs',
  'fuckmp.config.json',
  'vue3mp.config.js',
  'vue3mp.config.mjs',
  'vue3mp.config.ts',
  'vue3mp.config.mts',
  'vue3mp.config.json',
  '.vue3mprc.js',
  '.vue3mprc.ts',
  '.vue3mprc.json'
] as const)

const SUPPORTED_CONFIG_EXTENSIONS = ['.json', '.ts', '.mts', '.js', '.mjs'] as const

/** 单一只读项目配置快照。 */
export interface ResolvedProjectConfig {
  /** 实际命中的配置文件绝对路径（未命中时为 undefined） */
  readonly configPath: string | undefined
  /** 是否在磁盘上命中了用户配置文件 */
  readonly hasLoadedUserConfig: boolean
  /** 归一化并校验通过的只读编译器选项 */
  readonly compiler: Readonly<CompilerOptions>
  /** 原始加载的用户配置（未命中配置文件时为 undefined） */
  readonly loadedUserConfig: Readonly<UserConfig> | undefined
  /** 生效的用户配置（未命中配置文件时回退默认配置） */
  readonly userConfig: Readonly<UserConfig>
  /** 默认用户配置基准 */
  readonly defaultUserConfig: Readonly<UserConfig>
  /** 生效的样式配置 */
  readonly css: Readonly<{ pxToRpx: boolean }>
  /** 应用级配置（app.json） */
  readonly app: Readonly<NonNullable<UserConfig['app']>>
  /** 页面级配置映射 */
  readonly pages: Readonly<NonNullable<UserConfig['pages']>>
  /** 组件级配置映射 */
  readonly components: Readonly<NonNullable<UserConfig['components']>>
  /** 微信开发者工具工程配置（project.config.json） */
  readonly project: Readonly<NonNullable<UserConfig['project']>>
  /** 页面标题映射 */
  readonly pageTitles: Readonly<NonNullable<UserConfig['pageTitles']>>
}

export interface ResolveProjectConfigContext {
  /** 搜索起点目录（默认 process.cwd()） */
  cwd?: string
  /** 已预加载的配置对象（提供时跳过磁盘重复读取） */
  preloadedUserConfig?: UserConfig
  /** 预加载配置对应的文件路径 */
  preloadedConfigPath?: string
  /** 是否静默配置文件命中日志 */
  silent?: boolean
}

/** 递归深度冻结配置对象，防止编译中途意外篡改共享配置。 */
export function deepFreeze<T>(value: T): Readonly<T> {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value
  }
  Object.freeze(value)
  for (const key of Reflect.ownKeys(value)) {
    const child = (value as Record<PropertyKey, unknown>)[key]
    if (child && typeof child === 'object' && !Object.isFrozen(child)) {
      deepFreeze(child)
    }
  }
  return value
}

/** 按优先级查找项目配置文件路径（不执行文件读取）。 */
export function discoverProjectConfigPath(
  projectRoot: string,
  fallbackRoot?: string,
  explicitConfigPath?: string
): { path: string; displayName: string } | undefined {
  if (explicitConfigPath) {
    const resolvedExplicit = resolve(explicitConfigPath)
    if (existsSync(resolvedExplicit)) {
      return { path: resolvedExplicit, displayName: explicitConfigPath }
    }
  }

  for (const configFile of PROJECT_CONFIG_FILES) {
    const candidatePath = resolve(projectRoot, configFile)
    if (existsSync(candidatePath)) {
      return { path: candidatePath, displayName: configFile }
    }
  }

  if (fallbackRoot && resolve(fallbackRoot) !== resolve(projectRoot)) {
    for (const configFile of PROJECT_CONFIG_FILES) {
      const candidatePath = resolve(fallbackRoot, configFile)
      if (existsSync(candidatePath)) {
        return { path: candidatePath, displayName: configFile }
      }
    }
  }

  return undefined
}

/**
 * 严格同步读取并解析单个配置文件（支持 .ts / .mts / .js / .mjs / .json）。
 * 文件不存在、扩展名不受支持或语法错误时直接抛出异常。
 */
export function loadProjectConfigFile(filePath: string): UserConfig {
  const absolutePath = resolve(filePath)
  if (!SUPPORTED_CONFIG_EXTENSIONS.some(ext => absolutePath.endsWith(ext))) {
    throw new Error('不支持的配置文件格式，请使用 .ts / .mts / .js / .mjs / .json')
  }

  const content = readFileSync(absolutePath, 'utf-8')
  if (absolutePath.endsWith('.json')) {
    const parsed: unknown = JSON.parse(content)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('配置 JSON 顶层必须是对象')
    }
    return parsed as UserConfig
  }

  const isTypeScript = absolutePath.endsWith('.ts') || absolutePath.endsWith('.mts')
  const executableCode = isTypeScript
    ? transformSync(content, {
        loader: 'ts',
        format: 'cjs',
        target: 'es2022',
        sourcefile: absolutePath
      }).code
    : transformSync(normalizeJavaScriptConfigSource(content), {
        loader: 'js',
        format: 'cjs',
        target: 'es2022',
        sourcefile: absolutePath
      }).code

  const moduleObject: { exports: unknown } = { exports: {} }
  const sandbox = {
    module: moduleObject,
    exports: moduleObject.exports,
    require: createRequire(absolutePath),
    __dirname: dirname(absolutePath),
    __filename: absolutePath,
    process,
    console,
    defineConfig: <T>(config: T): T => config
  }
  new Script(executableCode, { filename: absolutePath }).runInContext(createContext(sandbox), {
    timeout: 1000
  })

  return normalizeUserConfigExport(moduleObject.exports)
}

/** 从统一 UserConfig 中提取可映射到 CompilerOptions 的字段。 */
function extractCompilerOptionsFromUserConfig(config: UserConfig): Partial<CompilerOptions> {
  const extracted: Partial<CompilerOptions> = {}
  if (config.input !== undefined) extracted.input = config.input
  if (config.output !== undefined) extracted.output = config.output
  if (config.mode !== undefined) extracted.mode = config.mode
  if (config.appId !== undefined) extracted.appId = config.appId
  if (config.framework !== undefined) extracted.framework = config.framework
  if (config.css !== undefined) extracted.css = { ...config.css }
  if (config.features !== undefined) {
    extracted.features = {
      ...DEFAULT_COMPILER_OPTIONS.features,
      ...config.features
    }
  }
  if (config.optimization !== undefined) {
    extracted.optimization = {
      ...DEFAULT_COMPILER_OPTIONS.optimization,
      ...config.optimization
    }
  }
  if (config.injection !== undefined) {
    extracted.injection = {
      ...DEFAULT_COMPILER_OPTIONS.injection,
      ...(config.injection.pureMode !== undefined && { pureMode: config.injection.pureMode }),
      page: {
        ...DEFAULT_COMPILER_OPTIONS.injection.page,
        ...config.injection.page
      },
      component: {
        ...DEFAULT_COMPILER_OPTIONS.injection.component,
        ...config.injection.component
      },
      reactivity: {
        ...DEFAULT_COMPILER_OPTIONS.injection.reactivity,
        ...config.injection.reactivity
      }
    }
  }
  return extracted
}

/** 合并两层 Partial<CompilerOptions>（后者显式字段覆盖前者）。 */
function overlayPartialCompilerOptions(
  base: Partial<CompilerOptions>,
  overrides: Partial<CompilerOptions>
): Partial<CompilerOptions> {
  const merged: Partial<CompilerOptions> = {
    ...base,
    ...overrides
  }
  if (base.css || overrides.css) {
    merged.css = { ...base.css, ...overrides.css }
  }
  if (base.features || overrides.features) {
    merged.features = {
      ...DEFAULT_COMPILER_OPTIONS.features,
      ...base.features,
      ...overrides.features
    }
  }
  if (base.optimization || overrides.optimization) {
    merged.optimization = {
      ...DEFAULT_COMPILER_OPTIONS.optimization,
      ...base.optimization,
      ...overrides.optimization
    }
  }
  if (base.injection || overrides.injection) {
    merged.injection = {
      ...DEFAULT_COMPILER_OPTIONS.injection,
      ...base.injection,
      ...overrides.injection,
      page: {
        ...DEFAULT_COMPILER_OPTIONS.injection.page,
        ...base.injection?.page,
        ...overrides.injection?.page
      },
      component: {
        ...DEFAULT_COMPILER_OPTIONS.injection.component,
        ...base.injection?.component,
        ...overrides.injection?.component
      },
      reactivity: {
        ...DEFAULT_COMPILER_OPTIONS.injection.reactivity,
        ...base.injection?.reactivity,
        ...overrides.injection?.reactivity
      }
    }
  }
  return merged
}

/**
 * 一次性解析并冻结项目完整配置（CompilerOptions + UserConfig）。
 */
export function resolveProjectConfig(
  options: Partial<CompilerOptions> = {},
  context: ResolveProjectConfigContext = {}
): ResolvedProjectConfig {
  const preliminaryInput = options.input ?? DEFAULT_COMPILER_OPTIONS.input
  const searchCwd = context.cwd ?? process.cwd()
  const defaultUserConfig = createDefaultUserConfig()

  let configPath: string | undefined = context.preloadedConfigPath ?? options.configPath
  let loadedUserConfig: UserConfig | undefined = context.preloadedUserConfig

  if (!loadedUserConfig) {
    const discovered = discoverProjectConfigPath(searchCwd, preliminaryInput, options.configPath)
    if (discovered) {
      configPath = discovered.path
      try {
        loadedUserConfig = loadProjectConfigFile(discovered.path)
        if (!context.silent) {
          logger.info(`加载用户配置: ${discovered.displayName || basename(discovered.path)}`)
        }
      } catch (error) {
        logger.error(`加载配置文件失败: ${discovered.path}`, error as Error)
        loadedUserConfig = {}
      }
    } else if (!context.silent) {
      logger.debug('未找到用户配置文件，使用默认配置')
    }
  }

  const fileCompilerDefaults =
    options.configPath && loadedUserConfig
      ? extractCompilerOptionsFromUserConfig(loadedUserConfig)
      : {}
  const combinedPartial = overlayPartialCompilerOptions(fileCompilerDefaults, options)
  const pxToRpx = combinedPartial.css?.pxToRpx ?? loadedUserConfig?.css?.pxToRpx ?? false
  const normalizedCompiler = normalizeCompilerOptions({
    ...combinedPartial,
    ...(configPath !== undefined && { configPath }),
    css: { ...combinedPartial.css, pxToRpx }
  })

  const validation = validateCompilerOptions(normalizedCompiler)
  if (!validation.valid) {
    throw new Error(`编译器选项验证失败: ${validation.errors.join(', ')}`)
  }

  const effectiveUserConfig: UserConfig = loadedUserConfig ?? defaultUserConfig
  const resolved: ResolvedProjectConfig = {
    configPath,
    hasLoadedUserConfig: loadedUserConfig !== undefined,
    compiler: normalizedCompiler,
    loadedUserConfig: loadedUserConfig ? { ...loadedUserConfig } : undefined,
    userConfig: { ...effectiveUserConfig },
    defaultUserConfig,
    css: { pxToRpx },
    app: { ...(effectiveUserConfig.app ?? {}) },
    pages: { ...(effectiveUserConfig.pages ?? {}) },
    components: { ...(effectiveUserConfig.components ?? {}) },
    project: { ...(effectiveUserConfig.project ?? {}) },
    pageTitles: { ...(effectiveUserConfig.pageTitles ?? {}) }
  }

  return deepFreeze(resolved)
}
