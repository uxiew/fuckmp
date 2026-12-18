import type { IndexedModelSegment } from './vue-template-model-path.js'
/**
 * Template 转换器
 */

import type { TemplateParseResult } from '@/parser/index.js'
import type { TransformContext } from '@/types/index.js'
import { getSimpleVueExpression, type VueTemplateRoot, type VueTemplateNode, type VueTemplateElement, type VueTemplateText, type VueTemplateInterpolation, type VueTemplateIf, type VueTemplateFor, type VueTemplateChild, type VueTemplateProp } from '@/parser/vue-template-ast.js'
import { logger, recordUnsupportedTemplateFeatures } from '@/utils/index.js'
import { EnhancedTemplateTransformer } from './enhanced-template-transformer.js'
import {
  transformBasicTemplateSyntax,
  transformTemplateTag,
  validateWxmlTransformResult
} from './template-string-utils.js'
import {
  transformTemplateAttributes,
  type TemplateDirectiveTransformer
} from './template-transformer-attribute-utils.js'
import {
  collectTemplateComponents,
  createDefaultDirectiveTransformers,
  createTemplateTransformResult,
  renderTemplateElement,
  renderTemplateForBlock,
  renderTemplateIfBranches,
  transformTemplateInterpolationNode,
  transformTemplateTextNode,
  transformVueComponentTagsInTemplate
} from './template-transformer-utils.js'
import { VueTemplateTransformer } from './vue-template-transformer.js'
import { StaticTemplateLoweringError } from './vue-template-static-lowering.js'

/**
 * 模板转换结果
 */
export interface TemplateTransformResult {
  /** 生成的 WXML 代码 */
  wxml: string
  /** 使用的组件列表 */
  components: Set<string>
  /** 生成的事件处理方法 */
  eventHandlers: Map<string, string>
  /** 绑定在自定义组件上的直传事件处理方法，payload 来自微信原生 event.detail */
  customEventHandlers?: Set<string>
  datasetEventHandlers?: Set<string>
  modelHandlers?: Map<string, NativeModelHandler>
  inlineUiEventHandlers?: Map<string, string>
  modelWarnings?: Array<{ message: string; line: number }>
  uiWarnings?: Array<{ message: string; line: number }>
  slotWarnings?: Array<{ message: string; line: number }>
  hasNativeSlotFallback?: boolean
  eventWarnings?: Array<{ message: string; line: number }>
  nativeTemplateRefs?: Array<{ names: string[]; selector: string; component: boolean; multiple?: true; deferred?: true; loading?: true; route?: string }>
  uiStyles?: Set<string>
  uiCheckboxModule?: string
  wxmlLiterals?: { module: string; values: Map<string, string> }
  wxmlBindingNormalization?: { module: string; kinds: Set<'class' | 'style'> }
  uiSlotTemplates?: string[]
  implicitComponentLines?: Map<string, number>
  uiNativeComponents?: Map<string, string>
  loweredDynamicComponents?: Set<number>
  trimStateCount?: number
}

export interface NativeModelHandler {
  path: string
  indexedSegments?: IndexedModelSegment[]
  target: 'ref' | 'reactive' | 'computed' | 'model'
  detailValue: boolean
  uiValue?: { kind: 'prop' | 'indexInto' } | { kind: 'constant'; value: import('./ui/contract.js').UiValue | null }
  trim: boolean
  number: boolean
  trimState?: string
  trimBlur?: boolean
  trimKeyCount?: number
}

/**
 * Template 转换器类
 */
export class TemplateTransformer {
  private directiveTransformers: Map<string, TemplateDirectiveTransformer>
  private enhancedTransformer: EnhancedTemplateTransformer
  private vueTransformer: VueTemplateTransformer
  private useEnhancedParser: boolean
  private useASTParser: boolean

  constructor(options?: { useEnhancedParser?: boolean; useASTParser?: boolean }) {
    this.directiveTransformers = createDefaultDirectiveTransformers()
    this.enhancedTransformer = new EnhancedTemplateTransformer()
    this.vueTransformer = new VueTemplateTransformer()
    this.useEnhancedParser = options?.useEnhancedParser ?? false
    this.useASTParser = options?.useASTParser ?? true // 默认使用 AST 解析器
  }

  /**
   * 转换模板
   */
  async transformTemplate(
    parseResult: TemplateParseResult,
    context: TransformContext
  ): Promise<TemplateTransformResult> {
    try {
      logger.debug(`转换模板: ${context.filename}`)

      // 优先使用 AST 转换器
      if (this.useASTParser) {
        logger.debug(`使用 Vue AST 模板转换器: ${context.filename}`)
        try {
          return await this.vueTransformer.transformTemplate(parseResult, context)
        } catch (error) {
          if (error instanceof StaticTemplateLoweringError) throw error
          logger.warn(`AST 转换器失败，回退到旧模板转换器: ${context.filename}`, error)
          recordUnsupportedTemplateFeatures(context, 'Vue AST 转换异常，已回退到旧模板转换器')
        }
      }

      // 如果启用了增强解析器，优先使用
      if (this.useEnhancedParser) {
        logger.debug(`使用增强模板转换器: ${context.filename}`)
        try {
          return await this.enhancedTransformer.transformTemplate(parseResult, context)
        } catch (error) {
          logger.warn(`增强转换器失败，回退到标准转换器: ${context.filename}`, error as Error)
        }
      }

      const result = createTemplateTransformResult()

      // 如果有 AST，转换 AST
      if (parseResult.ast) {
        result.wxml = this.transformAST(parseResult.ast, result, context)
      } else {
        // 如果没有 AST，使用简单的字符串替换
        // 使用原始模板内容进行转换
        result.wxml = this.transformByStringReplacement(parseResult.source, result, context)
      }

      // 如果转换结果为空，尝试备用方案
      if (!result.wxml.trim()) {
        logger.warn(`模板转换结果为空，使用备用方案: ${context.filename}`)
        logger.debug(`原始模板内容: ${parseResult.source}`)
        result.wxml = this.transformByStringReplacement(parseResult.source, result, context)
        logger.debug(`备用方案转换结果: ${result.wxml}`)
      }

      // 如果仍然为空，生成默认的页面容器
      if (!result.wxml.trim()) {
        logger.warn(`模板转换仍为空，生成默认容器: ${context.filename}`)
        result.wxml = '<view class="page-container"></view>'
      }

      // 收集组件信息
      collectTemplateComponents(parseResult.components, result, context)

      logger.debug(`模板转换完成: ${context.filename}`)
      return result

    } catch (error) {
      logger.error(`模板转换失败: ${context.filename}`, error as Error)
      throw error
    }
  }

  /**
   * 转换 AST
   */
  private transformAST(ast: VueTemplateRoot | VueTemplateElement, result: TemplateTransformResult, context: TransformContext): string {
    return this.transformNode(ast, result, context)
  }

  /**
   * 转换节点
   */
  private transformNode(node: VueTemplateNode, result: TemplateTransformResult, context: TransformContext): string {
    if (!node) return ''

    switch (node.type) {
      case 1: // ELEMENT
        return this.transformElement(node, result, context)
      case 2: // TEXT
        return this.transformText(node)
      case 5: // INTERPOLATION
        return this.transformInterpolation(node)
      case 9: // IF
        return this.transformIf(node, result, context)
      case 11: // FOR
        return this.transformFor(node, result, context)
      default:
        return ''
    }
  }

  /**
   * 转换元素节点
   */
  private transformElement(node: VueTemplateElement, result: TemplateTransformResult, context: TransformContext): string {
    const tag = transformTemplateTag(node.tag)
    const attrs = this.transformAttributes(node.props || [], result, context)
    const children = this.transformChildren(node.children || [], result, context)

    return renderTemplateElement(tag, attrs, children)
  }

  /**
   * 转换属性
   */
  private transformAttributes(props: VueTemplateProp[], result: TemplateTransformResult, context: TransformContext): string {
    return transformTemplateAttributes(props, this.directiveTransformers, result, context)
  }

  /**
   * 转换文本节点
   */
  private transformText(node: VueTemplateText): string {
    return transformTemplateTextNode(node)
  }

  /**
   * 转换插值表达式
   */
  private transformInterpolation(node: VueTemplateInterpolation): string {
    return transformTemplateInterpolationNode(node)
  }

  /**
   * 转换 if 节点
   */
  private transformIf(node: VueTemplateIf, result: TemplateTransformResult, context: TransformContext): string {
    const branches = node.branches || []
    return renderTemplateIfBranches(
      branches,
      children => this.transformChildren(children, result, context)
    )
  }

  /**
   * 转换 for 节点
   */
  private transformFor(node: VueTemplateFor, result: TemplateTransformResult, context: TransformContext): string {
    const source = getSimpleVueExpression(node.source) || ''
    const valueAlias = getSimpleVueExpression(node.valueAlias) || 'item'
    const keyAlias = getSimpleVueExpression(node.keyAlias) || 'index'

    return renderTemplateForBlock(
      source,
      valueAlias,
      keyAlias,
      this.transformChildren(node.children, result, context)
    )
  }

  /**
   * 转换子节点
   */
  private transformChildren(children: VueTemplateChild[], result: TemplateTransformResult, context: TransformContext): string {
    return children.map(child => this.transformNode(child, result, context)).join('')
  }

  /**
   * 通过字符串替换转换（备用方案）
   */
  private transformByStringReplacement(
    template: string,
    result: TemplateTransformResult,
    context: TransformContext
  ): string {
    let wxml = template

    logger.debug(`开始字符串替换转换，原始模板长度: ${template.length}`)

    // 1. 处理 Vue 组件标签（转换为 kebab-case）
    wxml = transformVueComponentTagsInTemplate(wxml, result, context)

    logger.debug(`事件转换前: ${wxml.substring(0, 200)}...`)
    wxml = transformBasicTemplateSyntax(wxml)
    logger.debug(`事件转换后: ${wxml.substring(0, 200)}...`)

    logger.debug(`字符串替换转换完成，转换后模板长度: ${wxml.length}`)
    return wxml
  }

  /**
   * 生成事件处理方法
   */
  generateEventHandlers(result: TemplateTransformResult): string {
    const handlers: string[] = []

    result.eventHandlers.forEach((code, name) => {
      handlers.push(`  ${name}(event) {
    ${code}
  }`)
    })

    return handlers.join(',\n\n')
  }

  /**
   * 验证模板转换结果
   */
  validateTransformResult(result: TemplateTransformResult): { valid: boolean; errors: string[] } {
    return validateWxmlTransformResult(result)
  }
}
