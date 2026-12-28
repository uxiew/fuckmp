/**
 * Style 解析器
 */

import { existsSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as sass from 'sass'
import postcss from 'postcss'
import autoprefixer from 'autoprefixer'
import { logger, readFile } from '@/utils/index.js'
import {
  analyzeStyleCss,
  createMiniprogramStylePlugin,
  createStyleParseResult,
  createStyleUnitPlugin,
  getStyleComplexityScore,
  shouldCompileStylePreprocessor
} from './style-parser-utils.js'

/**
 * 样式解析结果
 */
export interface StyleParseResult {
  /** 编译后的 CSS */
  css: string
  /** Source Map */
  map?: string
  /** 使用的 CSS 特性 */
  features: CSSFeature[]
  /** CSS 变量 */
  variables: Map<string, string>
  /** 选择器列表 */
  selectors: string[]
  /** 媒体查询 */
  mediaQueries: string[]
  /** 关键帧动画 */
  keyframes: string[]
  /** 错误信息 */
  errors: string[]
  /** 警告信息 */
  warnings: string[]
}

/**
 * CSS 特性
 */
export interface CSSFeature {
  name: string
  type: 'property' | 'value' | 'selector' | 'at-rule'
  supported: boolean
  fallback?: string
}

/**
 * Style 解析器类
 */
export class StyleParser {
  constructor(private readonly pxToRpx = false) {}

  /**
   * 解析样式内容
   */
  async parseStyle(
    content: string,
    lang: string = 'css',
    filename: string,
    options: {
      scoped?: boolean
      sourcemap?: boolean
      baseDir?: string
      preserveVariables?: boolean
      preserveKeyframes?: boolean
    } = {}
  ): Promise<StyleParseResult> {
    try {
      logger.debug(`解析样式: ${filename} (${lang})`)

      let css = content
      let map: string | undefined

      // 处理 CSS/SCSS @import 语句（对 Sass/SCSS 仅在命中本地文件时预展开，否则交由 Dart Sass loadPaths 原生解析）
      css = await this.processImports(css, filename, options.baseDir, shouldCompileStylePreprocessor(lang))

      // 预处理器编译（同时支持 scss 与缩进式 sass，透传 url/loadPaths 支持 @use/@forward/_partial）
      if (shouldCompileStylePreprocessor(lang)) {
        const result = await this.compileSCSS(css, filename, options.sourcemap, lang, options.baseDir)
        css = result.css
        map = result.map
      }

      // PostCSS 处理
      const postcssResult = await this.processPostCSS(css, filename, options.sourcemap, options.scoped, options.preserveKeyframes)
      css = postcssResult.css
      if (postcssResult.map) {
        map = postcssResult.map
      }

      // 分析 CSS
      const analysisResult = analyzeStyleCss(css)
      const result: StyleParseResult = createStyleParseResult(css, map, analysisResult)

      logger.debug(`样式解析完成: ${filename}`)
      return result
    } catch (error) {
      logger.error(`样式解析失败: ${filename}`, error as Error)
      throw error
    }
  }

  /**
   * 解析样式导入候选路径（兼容省略扩展名与 Sass _partial 约定）。
   */
  private resolveStyleImportCandidate(rawTarget: string): string | undefined {
    if (existsSync(rawTarget)) return rawTarget
    if (!extname(rawTarget)) {
      const dir = dirname(rawTarget)
      const base = basename(rawTarget)
      for (const candidate of [
        `${rawTarget}.scss`,
        `${rawTarget}.sass`,
        `${rawTarget}.css`,
        join(dir, `_${base}.scss`),
        join(dir, `_${base}.sass`),
        join(dir, `_${base}.css`),
        join(rawTarget, 'index.scss'),
        join(rawTarget, '_index.scss')
      ]) {
        if (existsSync(candidate)) return candidate
      }
    } else {
      const partial = join(dirname(rawTarget), `_${basename(rawTarget)}`)
      if (existsSync(partial)) return partial
    }
    return undefined
  }

  /**
   * 处理 @import 语句
   */
  private async processImports(
    content: string,
    filename: string,
    baseDir?: string,
    isSassPreprocessor = false,
    visited: Set<string> = new Set()
  ): Promise<string> {
    if (isSassPreprocessor) {
      // Sass 模式下如有 @use / @forward 或缩进语法，交由 Dart Sass 原生模块解析器处理，避免破坏命名空间作用域
      if (/@(?:use|forward)\b/.test(content)) {
        return content
      }
    }

    const importRegex = /@import\s+['"]([^'"]+)['"];?/g
    let processedContent = content
    let match: RegExpExecArray | null

    while ((match = importRegex.exec(content)) !== null) {
      const importPath = match[1]
      const fullMatch = match[0]

      if (!importPath || typeof importPath !== 'string' || importPath.startsWith('sass:')) {
        continue
      }

      const rawBase = baseDir && typeof baseDir === 'string'
        ? resolve(baseDir, importPath)
        : filename && typeof filename === 'string'
        ? join(dirname(filename), importPath)
        : resolve(process.cwd(), importPath)

      const resolvedPath = this.resolveStyleImportCandidate(rawBase)
      if (!resolvedPath) {
        if (!isSassPreprocessor) {
          logger.warn(`未找到导入样式文件，保留原 @import 语句: ${importPath}`)
        }
        continue
      }

      if (visited.has(resolvedPath)) {
        continue
      }

      try {
        const nextVisited = new Set(visited)
        nextVisited.add(resolvedPath)
        const importedContent = await readFile(resolvedPath)
        const importedFileDir = dirname(resolvedPath)
        const processedImportedContent = await this.processImports(
          importedContent,
          resolvedPath,
          importedFileDir,
          isSassPreprocessor,
          nextVisited
        )

        // 使用函数回调避免替换文本中的 $ 变量名触发 String.replace 特殊替换模式
        processedContent = processedContent.replace(fullMatch, () => processedImportedContent)
        logger.debug(`处理样式导入: ${importPath} -> ${resolvedPath}`)
      } catch (error) {
        logger.debug(`跳过预展开样式导入，转交编译器解析: ${importPath}`, error)
      }
    }

    return processedContent
  }

  /**
   * 编译 SCSS / Sass
   */
  private async compileSCSS(
    content: string,
    filename: string,
    sourcemap: boolean = false,
    lang: string = 'scss',
    baseDir?: string
  ): Promise<{ css: string; map?: string }> {
    try {
      const loadPaths = Array.from(new Set([
        ...(baseDir ? [resolve(baseDir)] : []),
        ...(filename ? [dirname(resolve(filename))] : []),
        process.cwd()
      ]))
      const compileOptions: sass.StringOptions<'sync'> & { silenceDeprecations?: string[] } = {
        style: 'expanded',
        syntax: lang === 'sass' ? 'indented' : 'scss',
        loadPaths,
        ...(filename && existsSync(resolve(filename)) ? { url: pathToFileURL(resolve(filename)) } : {}),
        sourceMap: sourcemap,
        sourceMapIncludeSources: sourcemap,
        silenceDeprecations: ['import']
      }
      const result = sass.compileString(content, compileOptions as sass.StringOptions<'sync'>)

      const returnValue: { css: string; map?: string } = {
        css: result.css
      }

      if (result.sourceMap) {
        returnValue.map = JSON.stringify(result.sourceMap)
      }

      return returnValue
    } catch (error) {
      logger.error(`SCSS 编译失败: ${filename}`, error as Error)
      throw error
    }
  }

  /**
   * PostCSS 处理
   */
  private async processPostCSS(
    css: string,
    filename: string,
    sourcemap = false,
    scoped = false,
    preserveKeyframes = false
  ): Promise<{ css: string; map?: string }> {
    try {
      const plugins = [
        autoprefixer(preserveKeyframes ? { remove: false } : undefined),
        createMiniprogramStylePlugin(scoped),
        createStyleUnitPlugin(this.pxToRpx)
      ]

      const result = await postcss(plugins).process(css, {
        from: filename,
        map: sourcemap ? { inline: false } : false
      })

      return {
        css: result.css,
        map: result.map?.toString()
      }
    } catch (error) {
      logger.error(`PostCSS 处理失败: ${filename}`, error as Error)
      throw error
    }
  }

  /**
   * 检查是否使用了不支持的特性
   */
  hasUnsupportedFeatures(result: StyleParseResult): boolean {
    return result.features.some(feature => !feature.supported)
  }

  /**
   * 获取样式复杂度评分
   */
  getComplexityScore(result: StyleParseResult): number {
    return getStyleComplexityScore(result)
  }
}
