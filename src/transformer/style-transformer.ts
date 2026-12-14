/**
 * Style 转换器
 */

import type { StyleParseResult } from '@/parser/index.js'
import type { TransformContext } from '@/types/index.js'
import { logger } from '@/utils/index.js'
import { lowerSfcCssBindings } from './sfc-css-bindings.js'
import {
  removeUnsupportedStyleRules,
  transformStyleProperties,
  transformStyleSelectors
} from './style-transformer-cleanup-utils.js'
import {
  addScopedStyles,
  countStyleRules,
  generateStyleScopeId,
  minifyCSS,
  transformStyleUnits
} from './style-transformer-utils.js'

/**
 * 样式转换结果
 */
export interface StyleTransformResult {
  /** 生成的 WXSS 代码 */
  wxss: string
  /** 作用域 ID */
  scopeId?: string
  /** 转换统计 */
  stats: {
    /** 原始规则数 */
    originalRules: number
    /** 转换后规则数 */
    transformedRules: number
    /** 移除的规则数 */
    removedRules: number
  }
}

/**
 * Style 转换器类
 */
export class StyleTransformer {
  constructor(private readonly pxToRpx = false) {}

  /**
   * 转换样式
   */
  async transformStyle(
    parseResult: StyleParseResult,
    context: TransformContext,
    options: {
      scoped?: boolean
      minify?: boolean
      preserveVariables?: boolean
      preserveKeyframes?: boolean
    } = {}
  ): Promise<StyleTransformResult> {
    try {
      logger.debug(`转换样式: ${context.filename}`)

      let wxss = lowerSfcCssBindings(parseResult.css, context)
      let scopeId: string | undefined

      // 统计信息
      const originalRules = countStyleRules(wxss)
      let removedRules = 0

      // 小程序样式转换
      wxss = this.transformMiniprogramStyles(wxss, !!options.scoped)
      wxss = wxss.replace(/(^|[{},])\s*:root(?=\s*[{,])/g, (_, prefix: string) =>
        prefix + (context.isPage || /(?:^|[/\\])app\.vue$/i.test(context.filename) ? 'page' : ':host'))

      // 作用域样式处理
      if (options.scoped) {
        scopeId = generateStyleScopeId(context.sourcePath ?? context.filename)
        wxss = addScopedStyles(wxss, scopeId, options.preserveKeyframes)
      }

      // 移除不支持的样式
      const { css: cleanedCss, removedCount } = removeUnsupportedStyleRules(wxss, options.preserveKeyframes)
      wxss = cleanedCss
      removedRules = removedCount

      // 代码压缩
      if (options.minify) {
        wxss = minifyCSS(wxss)
      }

      const transformedRules = countStyleRules(wxss)

      const result: StyleTransformResult = {
        wxss,
        ...(scopeId && { scopeId }),
        stats: {
          originalRules,
          transformedRules,
          removedRules
        }
      }

      logger.debug(`样式转换完成: ${context.filename}`)
      return result

    } catch (error) {
      logger.error(`样式转换失败: ${context.filename}`, error as Error)
      throw error
    }
  }

  /**
   * 转换小程序样式
   */
  private transformMiniprogramStyles(css: string, scoped: boolean): string {
    let transformedCSS = css

    // 单位转换
    transformedCSS = transformStyleUnits(transformedCSS, this.pxToRpx)

    // 选择器转换
    transformedCSS = transformStyleSelectors(transformedCSS, scoped)

    // 属性转换
    transformedCSS = transformStyleProperties(transformedCSS)

    return transformedCSS
  }

  /**
   * 验证样式转换结果
   */
  validateTransformResult(result: StyleTransformResult): { valid: boolean; errors: string[] } {
    const errors: string[] = []

    // 检查 WXSS 语法
    if (!result.wxss.trim()) {
      errors.push('生成的 WXSS 为空')
    }

    // 检查大括号匹配
    const openBraces = (result.wxss.match(/{/g) || []).length
    const closeBraces = (result.wxss.match(/}/g) || []).length

    if (openBraces !== closeBraces) {
      errors.push('WXSS 大括号不匹配')
    }

    // 检查是否包含不支持的属性
    const unsupportedProps = ['box-shadow', 'text-shadow', 'filter']
    unsupportedProps.forEach(prop => {
      if (result.wxss.includes(prop)) {
        errors.push(`包含不支持的属性: ${prop}`)
      }
    })

    return {
      valid: errors.length === 0,
      errors
    }
  }

  /**
   * 生成样式统计报告
   */
  generateStatsReport(result: StyleTransformResult): string {
    const { stats } = result

    return `样式转换统计:
- 原始规则数: ${stats.originalRules}
- 转换后规则数: ${stats.transformedRules}
- 移除规则数: ${stats.removedRules}
- 转换率: ${((stats.transformedRules / stats.originalRules) * 100).toFixed(1)}%`
  }

  /**
   * 获取样式复杂度评分
   */
  getComplexityScore(result: StyleTransformResult): number {
    let score = 0

    // 基于规则数量
    score += result.stats.transformedRules * 1

    // 基于移除的规则数量（复杂度惩罚）
    score += result.stats.removedRules * 2

    // 基于作用域样式
    if (result.scopeId) {
      score += 5
    }

    return score
  }
}
