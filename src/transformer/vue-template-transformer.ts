/**
 * 基于 @vue/compiler-sfc AST 的 Vue 模板转换器
 * 提供精确的 Vue 模板到小程序模板的转换
 */

import { compileTemplate } from '@vue/compiler-sfc'
import { recordUnsupportedTemplateCapabilities, recordUnsupportedTemplateFeatures, logger } from '@/utils/index.js'
import type { TransformContext } from '@/types/index.js'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'
import type { TemplateParseResult } from '@/parser/index.js'
import { transformVueTemplateFallbackString } from './vue-template-node-utils.js'
import { nativeChangeModelTags, toKebabCase } from './vue-template-node-basic-utils.js'
import { transformVueTemplateASTNode } from './vue-template-transformer-utils.js'
import { resolveUiTag } from './ui/registry.js'
import { renderCheckboxSelectionWxs } from './ui/group-selection.js'
import { finalizeWxmlLiterals } from './wxml-literals.js'
import { getInlineSfc } from './sfc-inline.js'
import { renderBindingNormalizer } from './wxml-binding-normalization.js'
import { isDynamicComponentTag } from './vue-template-dynamic-components.js'
import { StaticTemplateLoweringError } from './vue-template-static-lowering.js'

// 导入标准的转换结果类型
import type { TemplateTransformResult } from './template-transformer.js'

/**
 * Vue 模板转换器 - 基于 AST 精确操作
 */
export class VueTemplateTransformer {
  /**
   * 转换模板
   */
  async transformTemplate(
    parseResult: TemplateParseResult,
    context: TransformContext
  ): Promise<TemplateTransformResult> {
    try {
      logger.debug(`Vue AST 模板转换: ${context.filename}`)

      const result: TemplateTransformResult = {
        wxml: '',
        components: new Set(),
        eventHandlers: new Map(),
        customEventHandlers: new Set(),
        datasetEventHandlers: new Set()
      }

      recordUnsupportedTemplateCapabilities(parseResult.source, context)

      // 使用 @vue/compiler-sfc 编译模板获取 AST
      const compiledTemplate = compileTemplate({
        source: parseResult.source,
        filename: context.filename,
        id: context.filename,
        compilerOptions: {
          mode: 'module',
          isCustomElement: tag => nativeChangeModelTags.has(tag),
          prefixIdentifiers: false,
          hoistStatic: false,
          cacheHandlers: false
        }
      })

      if (compiledTemplate.errors.length > 0) {
        logger.warn(`Vue 模板编译警告: ${compiledTemplate.errors.join(', ')}`)
      }

      // 从编译结果中提取 AST
      if (compiledTemplate.ast) {
        context.templateWxsModules = collectWxsModules(compiledTemplate.ast, new Set(context.templateWxsModules))
        result.wxml = transformVueTemplateASTNode(compiledTemplate.ast, result, context)
        if (result.inlineUiEventHandlers?.size && context.data.__fmpSelfInstance === '') {
          result.wxml = result.wxml.replace(/<slot(?=[\s/>])/g, '<slot mark:fmpSelf="slot"')
        }
        if (context.hasNativeSlotPresence) result.hasNativeSlotFallback = true
        if (result.uiSlotTemplates?.length) result.wxml = result.uiSlotTemplates.join('\n') + '\n' + result.wxml
        if (result.uiCheckboxModule) result.wxml = renderCheckboxSelectionWxs(result.uiCheckboxModule) + result.wxml
      } else {
        // 如果没有 AST，回退到字符串处理
        logger.warn(`无法获取 AST，使用字符串处理: ${context.filename}`)
        result.wxml = transformVueTemplateFallbackString(parseResult.source, result)
        if (context.uiBindings?.size) {
          result.uiWarnings = [{ message: 'UI 组件降级: 无法获取 Vue AST，不能展开 fuckmp/ui', line: 1 }]
        }
      }

      result.wxml = finalizeWxmlLiterals(renderBindingNormalizer(result) + result.wxml, result, context)

      // 收集组件信息
      parseResult.components.forEach((component: string) => {
        if (isDynamicComponentTag(component)) return
        if (/^(?:Teleport|teleport|RouterView|router-view|Transition|transition|KeepAlive|keep-alive|Suspense|suspense)$/.test(component)) return
        if (resolveUiTag(component, context) !== undefined || getInlineSfc(context, component)) return
        result.components.add(component)
        if (!context.components.has(component) && !nativeChangeModelTags.has(component)) {
          if ([...context.components.keys()].some(name => toKebabCase(name) === component)) return
          context.components.set(component, `./${component}`)
          if (compiledTemplate.ast && /^[A-Z][\w]*$/.test(component)) {
            ;(result.implicitComponentLines ??= new Map()).set(component, findTagLine(compiledTemplate.ast, component) ?? 1)
          }
        }
      })
      result.uiNativeComponents?.forEach((source, tag) => context.components.set(tag, source))

      logger.debug(`Vue AST 模板转换完成: ${context.filename}`)
      return result

    } catch (error) {
      if (error instanceof StaticTemplateLoweringError) throw error
      logger.error(`Vue AST 模板转换失败: ${context.filename}`, error instanceof Error ? error : undefined)
      recordUnsupportedTemplateFeatures(context, 'Vue AST 转换异常，已回退到模板字符串转换')
      // 回退到字符串处理
      return this.fallbackTransform(parseResult, context)
    }
  }

  /**
   * 完全回退的转换方法
   */
  private async fallbackTransform(parseResult: TemplateParseResult, context: TransformContext): Promise<TemplateTransformResult> {
    logger.warn(`使用完全回退处理: ${context.filename}`)

    const result: TemplateTransformResult = {
      wxml: '',
      components: new Set(),
      eventHandlers: new Map(),
      customEventHandlers: new Set()
    }

    result.wxml = transformVueTemplateFallbackString(parseResult.source, result)
    result.wxml = finalizeWxmlLiterals(result.wxml, result, context)
    if (context.uiBindings?.size) {
      result.uiWarnings = [{ message: 'UI 组件降级: Vue AST 转换失败，不能展开 fuckmp/ui', line: 1 }]
    }
    return result
  }
}

function findTagLine(node: VueTemplateNode, tag: string): number | undefined {
  if (node.type === 1 && node.tag === tag) return node.loc.start.line
  const children = node.type === 9 ? node.branches : 'children' in node && node.type !== 8 ? node.children : []
  for (const child of children) {
    const line = findTagLine(child, tag)
    if (line !== undefined) return line
  }
  return undefined
}

function collectWxsModules(node: VueTemplateNode, modules = new Set<string>()): Set<string> {
  if (node.type === 1 && node.tag === 'wxs') {
    const moduleProp = node.props?.find(prop => prop.type === 6 && prop.name === 'module')
    const name = moduleProp?.type === 6 ? moduleProp.value?.content : undefined
    if (name) modules.add(name)
  }
  if ('children' in node && node.type !== 8) {
    node.children.forEach(child => collectWxsModules(child, modules))
  }
  if (node.type === 9) {
    node.branches?.forEach(branch => collectWxsModules(branch, modules))
  }
  return modules
}
