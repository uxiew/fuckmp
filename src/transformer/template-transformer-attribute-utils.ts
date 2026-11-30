/**
 * TemplateTransformer AST 属性与指令转换工具。
 */

import { VUE_DIRECTIVE_MAP } from '@/types/index.js'
import type { TransformContext } from '@/types/index.js'
import { getSimpleVueExpression, type VueTemplateDirective, type VueTemplateProp } from '@/parser/vue-template-ast.js'
import { buildClassBindingExpression, type TemplateDirectiveLike } from './template-string-utils.js'
import type { TemplateTransformResult } from './template-transformer.js'

export type TemplateDirectiveTransformer = (node: object, directive: TemplateDirectiveLike) => Record<string, string | boolean | undefined>

/** Vue compiler 会把静态 style 解析成 bind 指令，这里按原始属性文本恢复。 */
export function restoreLegacyStaticStyleBinding(directive: VueTemplateDirective): string | null {
  if (directive.name !== 'bind' || directive.rawName || getSimpleVueExpression(directive.arg) !== 'style') return null
  return directive.loc?.source.trimStart().match(/^style\s*=\s*(["'])([\s\S]*)\1$/)?.[2] ?? null
}

function readLegacyModifiers(modifiers: readonly unknown[]): string[] {
  return modifiers.filter((modifier): modifier is string => typeof modifier === 'string')
}

/**
 * 转换 Vue AST 属性列表为 WXML 属性字符串，保留旧 class 合并与属性输出顺序。
 */
export function transformTemplateAttributes(
  props: VueTemplateProp[],
  directiveTransformers: Map<string, TemplateDirectiveTransformer>,
  result: TemplateTransformResult,
  context: TransformContext
): string {
  const attrs: string[] = []
  let staticClass = ''
  let dynamicClass = ''

  // 第一遍：收集静态和动态类
  props.forEach(prop => {
    if (prop.type === 6) { // ATTRIBUTE
      if (prop.name === 'class') {
        staticClass = prop.value?.content || ''
      } else {
        attrs.push(`${prop.name}="${prop.value?.content || ''}"`)
      }
    } else if (prop.type === 7) { // DIRECTIVE
      if (prop.name === 'bind' && getSimpleVueExpression(prop.arg) === 'class') {
        dynamicClass = getSimpleVueExpression(prop.exp) || ''
      } else {
        const transformed = transformTemplateDirective(prop, directiveTransformers, result, context)
        Object.entries(transformed).forEach(([key, value]) => {
          if (typeof value === 'boolean') {
            if (value) attrs.push(key)
          } else {
            attrs.push(`${key}="${value}"`)
          }
        })
      }
    }
  })

  // 处理类绑定
  if (staticClass || dynamicClass) {
    const classExpression = buildClassBindingExpression(staticClass, dynamicClass)
    attrs.push(`class="{{${classExpression}}}"`)
  }

  return attrs.length > 0 ? ' ' + attrs.join(' ') : ''
}

/**
 * 转换单个 Vue AST 指令为 WXML 属性映射。
 */
export function transformTemplateDirective(
  directive: VueTemplateDirective,
  directiveTransformers: Map<string, TemplateDirectiveTransformer>,
  _result: TemplateTransformResult,
  _context: TransformContext
): Record<string, string | boolean | undefined> {
  const directiveName = directive.name === 'on' ? 'v-on' : `v-${directive.name}`
  const transformer = directiveTransformers.get(directiveName)

  if (transformer) {
    return transformer({}, {
      arg: getSimpleVueExpression(directive.arg),
      modifiers: readLegacyModifiers(directive.modifiers || []),
      expression: getSimpleVueExpression(directive.exp)
    })
  }

  // 默认处理
  const mappedName = VUE_DIRECTIVE_MAP[directiveName as keyof typeof VUE_DIRECTIVE_MAP]
  if (mappedName) {
    return { [mappedName]: `{{${getSimpleVueExpression(directive.exp) || ''}}}` }
  }

  return {}
}
