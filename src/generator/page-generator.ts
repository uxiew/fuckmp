/**
 * 页面代码生成器
 */

import type { TransformContext, GenerateResult, CompilerOptions } from '@/types/index.js'
import type { TemplateTransformResult, StyleTransformResult } from '@/transformer/index.js'
import { logger } from '@/utils/index.js'
import { generatePageWXSS, getPageTitle, hasPageLoadingState, hasPageRefreshHandler } from './page-generator-utils.js'
import { addScopeAttributes, generateScopeId, generateUsingComponents, removeCtxPrefixes, needsWxsHelpers, injectWxsHelpersImport } from './shared-generator-utils.js'

/**
 * 页面生成器类
 */
export class PageGenerator {
  private options: CompilerOptions['injection']

  constructor(options: CompilerOptions['injection']) {
    this.options = options
  }

  /**
   * 生成页面代码
   */
  async generatePage(
    templateResult: TemplateTransformResult,
    styleResults: StyleTransformResult | StyleTransformResult[],
    context: TransformContext
  ): Promise<Omit<GenerateResult, 'js'>> {
    try {
      logger.debug(`生成页面代码: ${context.filename}`)

      const result: Omit<GenerateResult, 'js'> = {
        json: this.generateJSON(context),
        wxml: this.generateWXML(templateResult, context, styleResults),
        wxss: this.generateWXSS(styleResults)
      }

      logger.debug(`页面代码生成完成: ${context.filename}`)
      return result

    } catch (error) {
      logger.error(`页面代码生成失败: ${context.filename}`, error as Error)
      throw error
    }
  }

  /**
   * 生成 JSON 配置
   */
  private generateJSON(context: TransformContext): Record<string, unknown> {
    const config: Record<string, unknown> = {
      usingComponents: generateUsingComponents(context.components, {
        debugLabel: '页面组件引用',
        errorLabel: '处理页面组件路径失败'
      }),
      navigationBarTitleText: getPageTitle(context.filename),
      enablePullDownRefresh: hasPageRefreshHandler(context),
      onReachBottomDistance: 50
    }

    // 如果有下拉刷新，添加相关配置
    if (hasPageRefreshHandler(context)) {
      config.backgroundTextStyle = 'dark'
      config.backgroundColor = '#ffffff'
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

    // 添加页面容器（仅在配置启用时）
    if (!this.options.pureMode && this.options.page.baseStyles) {
      wxml = `<view class="page-container">
  ${wxml}
</view>`
    }

    // 添加加载状态（仅在配置启用且用户定义了loading状态时）
    if (!this.options.pureMode && this.options.page.loadingState && hasPageLoadingState(context)) {
      wxml = `<view wx:if="{{loading}}" class="loading-container">
  <view class="loading-spinner"></view>
  <text class="loading-text">加载中...</text>
</view>
<view wx:else>
  ${wxml}
</view>`
    }

    // 只有在使用了 scoped 样式时才添加作用域属性
    if (context.hasScoped && context.filename) {
      const scopeId = [styles].flat().find(style => style?.scopeId)?.scopeId ?? generateScopeId(context.sourcePath ?? context.filename)
      wxml = addScopeAttributes(wxml, scopeId, [styles].flat().some(style => style?.wxss.includes(`.fmp-scope-${scopeId}`)))
    }

    // 如果 WXML 中使用了 WXS 辅助函数，注入引用
    if (needsWxsHelpers(wxml)) {
      // 从 filename 中提取 pages/ 开头的相对路径部分
      // /abs/path/pages/profile.vue → pages/profile → 1 级目录 → ../helpers.wxs
      // /abs/path/pages/index/index.vue → pages/index/index → 2 级目录 → ../../helpers.wxs
      const pagesMatch = context.filename.match(/pages\/.*$/)
      const relativePath = pagesMatch ? pagesMatch[0].replace(/\.vue$/, '') : context.filename
      // depth = 目录层数（路径段数减去文件名自身）
      const depth = relativePath.split('/').length - 1
      const prefix = '../'.repeat(depth)
      wxml = injectWxsHelpersImport(wxml, `${prefix}helpers.wxs`)
    }

    return wxml
  }

  /**
   * 生成 WXSS 样式
   */
  private generateWXSS(styleResults: StyleTransformResult | StyleTransformResult[]): string {
    return generatePageWXSS(styleResults, {
      includeBaseStyles: !this.options.pureMode && this.options.page.baseStyles
    })
  }
}
