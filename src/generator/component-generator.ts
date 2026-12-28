/**
 * 组件代码生成器
 */

import type { TransformContext, GenerateResult, CompilerOptions } from '@/types/index.js'
import type { TemplateTransformResult, StyleTransformResult } from '@/transformer/index.js'
import { logger } from '@/utils/index.js'
import { addScopeAttributes, generateScopeId, generateUsingComponents, removeCtxPrefixes, needsWxsHelpers, injectWxsHelpersImport } from './shared-generator-utils.js'

/**
 * 组件生成器类
 */
export class ComponentGenerator {
  private options: CompilerOptions['injection']

  constructor(options: CompilerOptions['injection']) {
    this.options = options
  }

  /**
   * 生成组件代码
   */
  async generateComponent(
    templateResult: TemplateTransformResult,
    styleResults: StyleTransformResult | StyleTransformResult[],
    context: TransformContext
  ): Promise<Omit<GenerateResult, 'js'>> {
    try {
      logger.debug(`生成组件代码: ${context.filename}`)

      const result: Omit<GenerateResult, 'js'> = {
        json: this.generateJSON(templateResult, context),
        wxml: this.generateWXML(templateResult, context, styleResults),
        wxss: this.generateWXSS(styleResults, context)
      }

      logger.debug(`组件代码生成完成: ${context.filename}`)
      return result

    } catch (error) {
      logger.error(`组件代码生成失败: ${context.filename}`, error as Error)
      throw error
    }
  }

  /**
   * 生成 JSON 配置
   */
  private generateJSON(
    templateResult: TemplateTransformResult,
    context: TransformContext
  ): Record<string, unknown> {
    const hasSlots = this.hasSlots(templateResult)

    const config: Record<string, unknown> = {
      component: true,
      usingComponents: generateUsingComponents(context.components, {
        debugLabel: '组件引用',
        errorLabel: '处理组件路径失败'
      }),
      // 有 slot 的组件使用 apply-shared，让父页面样式可以应用到 slot 内容
      styleIsolation: hasSlots ? 'apply-shared' : 'isolated'
    }

    return config
  }

  /**
   * 生成 WXML 模板
   */
  private generateWXML(templateResult: TemplateTransformResult, context: TransformContext, styles: StyleTransformResult | StyleTransformResult[]): string {
    let wxml = templateResult.wxml

    // 移除所有的 _ctx. 前缀（后处理步骤）
    wxml = removeCtxPrefixes(wxml)

    // 只有在使用了 scoped 样式时才添加作用域属性
    if (context.hasScoped && context.filename) {
      const scopeId = [styles].flat().find(style => style?.scopeId)?.scopeId ?? generateScopeId(context.sourcePath ?? context.filename)
      wxml = addScopeAttributes(wxml, scopeId, [styles].flat().some(style => style?.wxss.includes(`.fmp-scope-${scopeId}`)))
    }

    // 如果 WXML 中使用了 WXS 辅助函数，注入引用
    if (needsWxsHelpers(wxml)) {
      // 组件在 components/ 目录下，helpers.wxs 在根目录
      wxml = injectWxsHelpersImport(wxml, '../helpers.wxs')
    }

    return wxml
  }

  /**
   * 生成 WXSS 样式
   */
  private generateWXSS(styleResults: StyleTransformResult | StyleTransformResult[], _context: TransformContext): string {
    if (!styleResults) {
      return ''
    }

    // 如果是单个样式结果，直接返回
    if (!Array.isArray(styleResults)) {
      return styleResults.wxss
    }

    // 如果是多个样式结果，合并它们
    const allStyles = styleResults
      .filter(result => result && result.wxss)
      .map(result => result.wxss)
      .join('\n\n')

    return allStyles
  }

  /**
   * 检查是否有插槽
   */
  private hasSlots(templateResult: TemplateTransformResult): boolean {
    return templateResult.wxml.includes('<slot')
  }

}
