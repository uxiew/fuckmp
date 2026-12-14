/**
 * 编译器用户配置合并工具。
 *
 * 主编译流程只负责阶段编排；页面/组件 JSON 配置合并和组件路径解析集中在这里，
 * 避免 `compiler.ts` 继续堆积配置细节。
 */
import { existsSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import type { UserConfig } from '@/config/user-config.js'
import type { TemplateTransformResult } from '@/transformer/template-transformer.js'
import type { TransformContext } from '@/types/index.js'
import { toKebabCase } from '@/transformer/vue-template-node-basic-utils.js'
import { getRelativePath, isPageComponent, logger, type PathResolver } from '@/utils/index.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { isDeclaredPage } from '@/generator/config-generator-utils.js'

export function validateIndependentComponents(
  config: Record<string, unknown>, route: string, { root, file, template, line }: { root: string; file: string; template: string; line: number },
  wxml: string, globals: Readonly<Record<string, string>> = {}
): void {
  const local = (config.usingComponents ?? {}) as Record<string, string>
  const renderedTags = new Set([...wxml.matchAll(/<!--[\s\S]*?-->|<([\w-]+)(?=[\s/>])/g)].map(match => match[1]))
  const globalsUsed = Object.entries(globals).filter(([tag]) => renderedTags.has(tag) && !Object.hasOwn(local, tag))
  for (const [name, source] of [...Object.entries(local), ...globalsUsed]) {
    if (source.startsWith('plugin://')) continue
    const base = Object.hasOwn(local, name) ? posix.dirname(route) : ''
    const target = source.startsWith('/') ? posix.normalize(source).slice(1) : posix.normalize(posix.join(base, source))
    if (target.startsWith(root + '/')) continue
    const tag = [...template.matchAll(/<!--[\s\S]*?-->|<([\w-]+)(?=[\s/>])/g)]
      .find(match => match[1] && toKebabCase(match[1]) === name)
    const start = line + (tag ? template.slice(0, tag.index).split('\n').length - 1 : 0)
    const alternative = target.startsWith('__fmp_packages/')
      ? '请改用普通分包，或将组件源码及其依赖复制到该分包并从包内引用'
      : '请将组件移入该分包，或改用普通分包'
    throw new NativeFunctionCodegenError(start,
      `独立分包 ${root} 不能引用包外组件 <${name}> (${source})；${alternative}`, file)
  }
}

export function pruneMissingImplicitComponents(
  result: TemplateTransformResult | undefined, context: TransformContext, inputRoot: string, userConfig: UserConfig
): void {
  if (!result?.implicitComponentLines?.size) return
  const relative = getRelativePath(inputRoot, context.filename).replace(/\.vue$/, '')
  const config = context.isPage ? userConfig.pages?.[relative] : userConfig.components?.[relative]
  for (const [tag, line] of result.implicitComponentLines) {
    const name = toKebabCase(tag)
    if (Object.hasOwn(config?.usingComponents ?? {}, name)) continue
    const path = resolve(inputRoot, 'components', tag)
    if (existsSync(path + '.vue') || existsSync(path + '.js') && existsSync(path + '.wxml')) continue
    context.components.delete(tag)
    result.components.delete(tag)
    ;(result.uiWarnings ??= []).push({ line, message: `未找到组件 <${tag}>：请显式导入或配置 usingComponents` })
  }
}

/**
 * 应用用户配置到 JSON 文件时所需的上下文。
 */
export interface ApplyUserConfigToJsonOptions {
  /** 当前输入 Vue 文件路径。 */
  inputPath: string
  /** 生成器产出的默认 JSON 配置。 */
  defaultConfig: Record<string, unknown>
  /** 编译输入根目录。 */
  inputRoot: string
  /** 用户配置对象。 */
  userConfig?: UserConfig
  /** 组件路径解析器。 */
  pathResolver: PathResolver
  isPage?: boolean
}

/**
 * 将用户页面/组件配置合并到生成器默认 JSON 配置，并处理 usingComponents 路径。
 */
export function applyUserConfigToJson({
  inputPath,
  defaultConfig,
  inputRoot,
  userConfig,
  pathResolver,
  isPage,
}: ApplyUserConfigToJsonOptions): Record<string, unknown> {
  const relativePath = getRelativePath(inputRoot, inputPath).replace(/\.vue$/, '')

  logger.debug(`应用用户配置: ${inputPath} -> ${relativePath}`)

  if (!userConfig) {
    logger.debug('没有用户配置')
    return processComponentPaths(defaultConfig, inputPath, pathResolver)
  }

  let finalConfig = defaultConfig

  if (isPage ?? (defaultConfig.component !== true && (isPageComponent(inputPath) || isDeclaredPage(relativePath, userConfig.app)))) {
    const pageConfig = userConfig.pages?.[relativePath]
    const title = userConfig.pageTitles?.[relativePath] ?? userConfig.pageTitles?.[relativePath.split('/').at(-1)!.toLowerCase()]
    logger.debug(`页面配置查找: ${relativePath}`, pageConfig ? '找到' : '未找到')
    if (title !== undefined || pageConfig) {
      finalConfig = { ...defaultConfig, ...(title !== undefined && { navigationBarTitleText: title }), ...pageConfig }
    }
  } else {
    const componentConfig = userConfig.components?.[relativePath]
    logger.debug(`组件配置查找: ${relativePath}`, componentConfig ? '找到' : '未找到')
    logger.debug('可用的组件配置键:', Object.keys(userConfig.components || {}))
    if (componentConfig) {
      logger.debug('默认配置:', defaultConfig)
      logger.debug('用户配置:', componentConfig)
      finalConfig = { ...defaultConfig, ...componentConfig }
      logger.debug('合并后配置:', finalConfig)
    }
  }

  if (defaultConfig.componentPlaceholder) {
    finalConfig = {
      ...finalConfig,
      usingComponents: { ...defaultConfig.usingComponents as object, ...finalConfig.usingComponents as object },
      componentPlaceholder: { ...defaultConfig.componentPlaceholder as object, ...finalConfig.componentPlaceholder as object }
    }
  }
  return processComponentPaths(finalConfig, inputPath, pathResolver)
}

/**
 * 处理组件路径，将别名路径转换为相对路径。
 */
export function processComponentPaths(
  config: Record<string, unknown> & { usingComponents?: Record<string, string> },
  fromFile: string,
  pathResolver: PathResolver
): Record<string, unknown> {
  if (!config.usingComponents) {
    return config
  }

  const processedConfig = { ...config }
  const processedComponents: Record<string, string> = {}

  logger.debug(`处理组件路径，源文件: ${fromFile}`)
  logger.debug(`原始组件配置:`, config.usingComponents)

  Object.entries(config.usingComponents).forEach(([name, path]) => {
    try {
      let actualPath = path

      if (
        !actualPath.endsWith('.vue') &&
        !actualPath.endsWith('.js') &&
        !actualPath.endsWith('.ts')
      ) {
        actualPath = actualPath + '.vue'
      }

      if (
        !actualPath.includes('/') &&
        !actualPath.startsWith('@') &&
        !actualPath.startsWith('./') &&
        !actualPath.startsWith('../')
      ) {
        actualPath = `@/components/${actualPath}`
        logger.debug(`推断组件路径: ${name} -> ${actualPath}`)
      }

      const resolvedPath = pathResolver.resolveComponentPath(fromFile, actualPath)
      processedComponents[name] = resolvedPath
      logger.debug(`组件路径解析: ${name}: ${path} -> ${actualPath} -> ${resolvedPath}`)
    } catch (error) {
      logger.error(`组件路径解析失败: ${name}: ${path}`, error as Error)
      processedComponents[name] = path
    }
  })

  processedConfig.usingComponents = processedComponents
  return processedConfig
}
