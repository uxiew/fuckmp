/**
 * TemplateTransformer 轻量工具。
 */

import type { TransformContext } from '@/types/index.js'
import { getSimpleVueExpression, type VueTemplateChild, type VueTemplateIfBranch, type VueTemplateInterpolation, type VueTemplateText } from '@/parser/vue-template-ast.js'
import type { TemplateDirectiveTransformer } from './template-transformer-attribute-utils.js'
import { logger } from '@/utils/index.js'
import type { TemplateTransformResult } from './template-transformer.js'
import {
  toKebabCase,
  transformVForDirective,
  transformVModelDirective,
  transformVOnDirective
} from './template-string-utils.js'

const SELF_CLOSING_TEMPLATE_TAGS = [
  'input',
  'image',
  'icon',
  'progress',
  'slider',
  'switch',
  'audio',
  'video',
  'camera',
  'live-player',
  'live-pusher',
  'map',
  'canvas',
  'open-data',
  'web-view'
] as const

/**
 * 创建标准 AST 指令转换器集合。
 */
export function createDefaultDirectiveTransformers(): Map<string, TemplateDirectiveTransformer> {
  const directiveTransformers = new Map<string, TemplateDirectiveTransformer>()

  directiveTransformers.set('v-model', (_node, directive) => {
    return transformVModelDirective(directive)
  })

  directiveTransformers.set('v-for', (_node, directive) => {
    return transformVForDirective(directive)
  })

  directiveTransformers.set('v-if', (_node, directive) => {
    return { 'wx:if': `{{${directive.expression}}}` }
  })

  directiveTransformers.set('v-else-if', (_node, directive) => {
    return { 'wx:elif': `{{${directive.expression}}}` }
  })

  directiveTransformers.set('v-else', () => {
    return { 'wx:else': true }
  })

  directiveTransformers.set('v-show', (_node, directive) => {
    return { hidden: `{{!(${directive.expression})}}` }
  })

  directiveTransformers.set('v-on', (_node, directive) => {
    return transformVOnDirective(directive)
  })

  return directiveTransformers
}

/**
 * 创建标准模板转换结果对象。
 */
export function createTemplateTransformResult(): TemplateTransformResult {
  return {
    wxml: '',
    components: new Set(),
    eventHandlers: new Map(),
    customEventHandlers: new Set()
  }
}

/**
 * 按旧规则收集模板解析阶段识别出的组件依赖。
 */
export function collectTemplateComponents(
  components: Iterable<string>,
  result: TemplateTransformResult,
  context: TransformContext
): void {
  for (const component of components) {
    result.components.add(component)
    if (!context.components.has(component)) context.components.set(component, `./${component}`)
  }
}

/**
 * 渲染元素节点，保留旧自闭合标签列表与输出格式。
 */
export function renderTemplateElement(tag: string, attrs: string, children: string): string {
  if ((SELF_CLOSING_TEMPLATE_TAGS as readonly string[]).includes(tag)) {
    return `<${tag}${attrs} />`
  }

  return `<${tag}${attrs}>${children}</${tag}>`
}

/**
 * 转换文本节点。
 */
export function transformTemplateTextNode(node: VueTemplateText): string {
  return node.content || ''
}

/**
 * 转换插值节点。
 */
export function transformTemplateInterpolationNode(node: VueTemplateInterpolation): string {
  return `{{${getSimpleVueExpression(node.content) || ''}}}`
}

/**
 * 渲染 v-for block，保留旧换行和缩进格式。
 */
export function renderTemplateForBlock(
  source: string,
  valueAlias: string,
  keyAlias: string,
  children: string
): string {
  return `<block wx:for="{{${source}}}" wx:for-item="${valueAlias}" wx:for-index="${keyAlias}" wx:key="${keyAlias}">
      ${children}
    </block>`
}

/**
 * 渲染 v-if / v-else-if / v-else 分支，保留旧换行和缩进格式。
 */
export function renderTemplateIfBranches(
  branches: VueTemplateIfBranch[],
  renderChildren: (children: VueTemplateChild[]) => string
): string {
  let output = ''

  branches.forEach((branch, index) => {
    if (index === 0) {
      output += `<block wx:if="{{${getSimpleVueExpression(branch.condition)}}}">
          ${renderChildren(branch.children)}
        </block>`
    } else if (branch.condition) {
      output += `<block wx:elif="{{${getSimpleVueExpression(branch.condition)}}}">
          ${renderChildren(branch.children)}
        </block>`
    } else {
      output += `<block wx:else>
          ${renderChildren(branch.children)}
        </block>`
    }
  })

  return output
}

/**
 * 转换 fallback 字符串中的 Vue 组件标签，并记录组件使用。
 */
export function transformVueComponentTagsInTemplate(
  wxml: string,
  result: TemplateTransformResult,
  context: TransformContext
): string {
  const componentRegex = /<([A-Z][a-zA-Z0-9]*)((?:\s+[^>]*)?)(\/?)>/g
  const closeTagRegex = /<\/([A-Z][a-zA-Z0-9]*)>/g

  const transformedOpenTags = wxml.replace(componentRegex, (_match, tagName, attributes, selfClosing) => {
    const kebabName = toKebabCase(tagName)

    result.components.add(tagName)
    if (!context.components.has(tagName)) context.components.set(tagName, `@/components/${tagName}.vue`)

    logger.debug(`转换 Vue 组件: ${tagName} -> ${kebabName}`)

    return `<${kebabName}${attributes}${selfClosing}>`
  })

  return transformedOpenTags.replace(closeTagRegex, (_match, tagName) => {
    const kebabName = toKebabCase(tagName)
    return `</${kebabName}>`
  })
}
