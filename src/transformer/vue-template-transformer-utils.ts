/**
 * Vue template transformer AST rendering helpers.
 */

import { parseExpression } from '@babel/parser'
import { isExpression, type Expression } from '@babel/types'
import { getSimpleVueExpression, type VueTemplateDirective, type VueTemplateElement, type VueTemplateExpression, type VueTemplateFor, type VueTemplateIf, type VueTemplateNode, type VueTemplateProp } from '@/parser/vue-template-ast.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/index.js'
import type { TransformContext } from '@/types/index.js'
import type { NativeModelHandler, TemplateTransformResult } from './template-transformer.js'
import {
  extractVueTemplateExpression,
  extractWxmlTemplateExpression,
  isVueTemplateSelfClosingTag,
  mapVueTemplateEventName,
  resolveVueTemplateForKeyExpression,
  resolveStaticSlotTemplateName,
  transformVueTemplateClassBinding,
  transformVueTemplateEventHandler,
  transformVueTemplateInterpolationNode,
  transformVueTemplateTextNode,
  transformVueTemplateTagName,
  transformVueTemplateVModel,
  renderUiModelValue,
  renderVueTemplateModelValue
} from './vue-template-node-utils.js'
import { createModelLoop, isLoopAlias, resolveIndexedModel, type ModelLoop } from './vue-template-model-path.js'
import { isCustomComponentTag, nativeChangeModelTags } from './vue-template-node-basic-utils.js'
import { validateWxmlExpression } from './wxml-expression-utils.js'
import { renderUiElement, type UiRootAttributes } from './ui/render.js'
import { collectInlineUiEvents, resolveUiEventKey } from './ui/events.js'
import type { UiSelection } from './ui/group-selection.js'
import { applyUiItemClass } from './ui/item-class.js'
import { renderLiteralWxmlText } from './wxml-literals.js'
import { expandInlineSfc, getInlineSfc } from './sfc-inline.js'
import { isNativeSfcEvent } from './sfc-native-events.js'

/**
 * Renders a Vue template AST child node to WXML.
 */
export type VueTemplateChildRenderer = (node: VueTemplateNode, selection?: UiSelection | null, itemClass?: string) => string

/**
 * 转换 Vue template AST 节点。
 */
export function transformVueTemplateASTNode(
  node: VueTemplateNode,
  result: TemplateTransformResult,
  context: TransformContext,
  loops: readonly ModelLoop[] = [],
  selection: UiSelection | null = null, itemClass?: string
): string {
  if (!node) return ''
  const renderChild: VueTemplateChildRenderer = (child, scope = selection, item) => transformVueTemplateASTNode(child, result, context, loops, scope, item)
  const renderItem = (child: VueTemplateNode) => renderChild(child, selection, itemClass)

  switch (node.type) {
    case 1: // ELEMENT
      if (itemClass && node.tag === 'block') {
        return transformVueTemplateElementNode(node, result, context, renderItem, loops, selection)
      }
      return applyUiItemClass(transformVueTemplateElementNode(node, result, context, renderChild, loops, selection), itemClass)
    case 2: // TEXT
      return applyUiItemClass(renderLiteralWxmlText(transformVueTemplateTextNode(node), result, context), itemClass)
    case 5: // INTERPOLATION
      return applyUiItemClass(transformVueTemplateInterpolationNode(node, context), itemClass)
    case 8: // COMPOUND_EXPRESSION - 复合表达式（混合文本+插值）
      if ('children' in node) {
        return applyUiItemClass(node.children.map(child => {
          // Vue 编译器用 " + " 字符串表示 JS 拼接，WXML 中不需要
          if (typeof child === 'string') {
            return child === ' + ' ? '' : child
          }
          return typeof child === 'symbol' ? '' : renderChild(child)
        }).join(''), itemClass)
      }
      return ''
    case 12: // TEXT_CALL - compileTemplate 包装的文本节点
      if (node.content) {
        return renderItem(node.content)
      }
      return ''
    case 9: // IF
      return transformVueTemplateIfNode(
        node,
        context,
        renderItem
      )
    case 11: { // FOR
      const { item, index } = getForAliases(node)
      const source = extractWxmlTemplateExpression(node.source, context)
      const nestedLoops = [...loops, createModelLoop(item, index, source, loops)]
      return transformVueTemplateForNode(
        node,
        context,
        child => transformVueTemplateASTNode(child, result, context, nestedLoops, selection, itemClass)
      )
    }
    case 3: // COMMENT
      return ''
    case 0: // ROOT
    case 10: // IF_BRANCH
      return node.children.map(renderItem).join('')
    default:
      return ''
  }
}

/**
 * 转换 Vue template v-if / v-else-if / v-else AST 节点。
 */
export function transformVueTemplateIfNode(
  node: VueTemplateIf,
  context: TransformContext,
  renderChild: VueTemplateChildRenderer
): string {
  let output = ''

  node.branches?.forEach((branch, index) => {
    let directive: string
    if (branch.condition) {
      const condition = escapeAttributeExpression(extractWxmlTemplateExpression(branch.condition, context))
      directive = index === 0
        ? `wx:if="{{${condition}}}"`
        : `wx:elif="{{${condition}}}"`
    } else {
      directive = 'wx:else'
    }

    const children = branch.children || []
    // 当只有一个元素节点时，直接在该元素上注入指令
    const [firstChild] = children
    if (children.length === 1 && firstChild?.type === 1) {
      const childWxml = renderChild(firstChild)
      output += injectAttributeToOpenTag(childWxml, directive)
    } else {
      output += `<block ${directive}>`
      output += children.map(child => renderChild(child)).join('')
      output += '</block>'
    }
  })

  return output
}

/**
 * 转换 Vue template v-for AST 节点。
 */
export function transformVueTemplateForNode(
  node: VueTemplateFor,
  context: TransformContext,
  renderChild: VueTemplateChildRenderer
): string {
  const source = extractWxmlTemplateExpression(node.source, context)
  const { item: valueAlias, index: keyAlias } = getForAliases(node)
  if (!/^[\w$]+$/.test(valueAlias) || !/^[\w$]+$/.test(keyAlias)) {
    recordUnsupportedTemplateFeatures(context, 'v-for destructured alias')
    return ''
  }
  const keyExpression = resolveVueTemplateForKeyExpression(node, valueAlias, context)
  const data = context.data?.[source]
  if (node.objectIndexAlias || source.trimStart().startsWith('{') ||
      (data !== null && typeof data === 'object' && !Array.isArray(data))) {
    recordUnsupportedTemplateFeatures(context, 'v-for object enumeration')
    return ''
  }
  const iterable = /^\d+$/.test(source) ? `wxsH.range(${source})` : source
  const key = keyExpression ? ` wx:key="${keyExpression}"` : ''
  const forAttrs = `wx:for="{{${escapeAttributeExpression(iterable)}}}" wx:for-item="${valueAlias}" wx:for-index="${keyAlias}"${key}`

  const children = node.children || []
  // 当只有一个元素节点时，直接在该元素上注入 wx:for 属性
  const [firstChild] = children
  if (children.length === 1 && firstChild?.type === 1) {
    const childWxml = renderChild(firstChild)
    return injectAttributeToOpenTag(childWxml, forAttrs)
  }

  const childrenWxml = children.map(child => renderChild(child)).join('')
  return `<block ${forAttrs}>${childrenWxml}</block>`
}

function getForAliases(node: VueTemplateFor) {
  return {
    item: node.valueAlias?.loc?.source ?? getSimpleVueExpression(node.valueAlias) ?? 'item',
    index: node.keyAlias?.loc?.source ?? getSimpleVueExpression(node.keyAlias) ?? `__fmpIndex${node.loc?.start?.offset ?? 0}`
  }
}

/**
 * 在已渲染的 WXML 字符串的第一个开标签中注入属性。
 */
function injectAttributeToOpenTag(wxml: string, attributes: string): string {
  const match = wxml.match(/^(<[\w-]+)/)
  if (match) {
    return wxml.replace(match[0], `${match[0]} ${attributes}`)
  }
  return `<block ${attributes}>${wxml}</block>`
}

/**
 * 转换 Vue template element AST 节点。
 */
export function transformVueTemplateElementNode(
  node: VueTemplateElement,
  result: TemplateTransformResult,
  context: TransformContext,
  renderChild: VueTemplateChildRenderer,
  loops: readonly ModelLoop[] = [],
  selection: UiSelection | null = null
): string {
  const inline = getInlineSfc(context, node.tag)
  if (inline) node = expandInlineSfc(node, inline, result, context)
  const staticSlotName = resolveStaticSlotTemplateName(node)
  if (staticSlotName) {
    const slotChildren = (node.children || []).map(child => renderChild(child)).join('')
    return staticSlotName === 'default'
      ? slotChildren
      : `<view slot="${staticSlotName}">${slotChildren}</view>`
  }

  return renderUiElement(node, context, result, renderChild, (props, tag, attrs, events) =>
    transformVueTemplateElementProps(props, result, context, tag, loops, attrs, events), renderElement, selection
  ) ?? renderElement(node.tag)

  function renderElement(sourceTag: string, events?: Readonly<Record<string, string>>): string {
    const tagName = transformVueTemplateTagName(sourceTag)
    const attributes = transformVueTemplateElementProps(node.props || [], result, context, sourceTag, loops, undefined, events)
    const html = node.props?.find(prop => prop.type === 7 && prop.name === 'html')
    const children = html?.type === 7 && html.exp
      ? `<rich-text nodes="{{${escapeAttributeExpression(extractWxmlTemplateExpression(html.exp, context))}}}"></rich-text>`
      : (node.children || []).map(child => renderChild(child,
        tagName === 'checkbox-group' || tagName === 'radio-group' ? null : selection)).join('')
    return isVueTemplateSelfClosingTag(tagName, children)
      ? `<${tagName}${attributes} />`
      : `<${tagName}${attributes}>${children}</${tagName}>`
  }
}

/**
 * 转换 Vue template element props AST 列表。
 */
export function transformVueTemplateElementProps(
  props: VueTemplateProp[],
  result: TemplateTransformResult,
  context: TransformContext,
  tagName?: string,
  loops: readonly ModelLoop[] = [],
  uiAttrs?: UiRootAttributes,
  eventMap?: Readonly<Record<string, string>>
): string {
  const attrs: string[] = []
  let staticClass = ''
  let dynamicClass = ''
  let staticStyle = ''
  let dynamicStyle = ''
  const uiEvents = uiAttrs && (uiAttrs.modelWrite || eventMap && !isCustomComponentTag(tagName)) ? collectInlineUiEvents() : undefined

  props.forEach(prop => {
    if (prop.type === 6) {
      if (prop.name === 'class') {
        staticClass = prop.value?.content || ''
      } else if (prop.name === 'style') {
        staticStyle = prop.value?.content || ''
      } else {
        const attrName = mapVueTemplateAttributeName(tagName, prop.name)
        attrs.push(`${attrName}="${prop.value?.content || ''}"`)
      }
      return
    }

    if (prop.type === 7) {
      const arg = prop.name === 'bind' ? resolveStaticDirectiveArgument(prop.arg) : undefined
      if (arg === 'style') {
        const legacyStaticStyle = restoreLegacyStaticStyleBinding(prop)
        if (legacyStaticStyle !== null) {
          staticStyle = legacyStaticStyle
        } else {
          dynamicStyle = extractWxmlTemplateExpression(prop.exp, context)
        }
        return
      }

      if (arg === 'class') {
        dynamicClass = extractWxmlTemplateExpression(prop.exp, context)
        return
      }

      const transformed = transformVueTemplateDirective(prop, result, context, tagName, loops, eventMap, uiAttrs?.modelWrite)
      if (uiEvents && transformed && (prop.name === 'on' || prop.name === 'model')) {
        const detailValue = prop.name === 'on' && resolveUiEventKey(eventMap, resolveStaticDirectiveArgument(prop.arg) ?? '') === 'update:modelValue' &&
          !!eventMap?.['update:modelValue']
        attrs.push(...uiEvents.add(Array.isArray(transformed) ? transformed : [transformed], prop.name === 'model', detailValue))
        return
      }
      if (Array.isArray(transformed)) {
        attrs.push(...transformed)
      } else if (transformed) {
        attrs.push(transformed)
      }
    }
  })
  if (uiEvents) attrs.push(...uiEvents.render(result, context))

  if (uiAttrs?.className) staticClass = [uiAttrs.className, staticClass].filter(Boolean).join(' ')
  if (uiAttrs?.dynamicClass) {
    const staticAndUser = transformVueTemplateClassBinding(staticClass, dynamicClass)
    const uiClass = `{{${escapeAttributeExpression(uiAttrs.dynamicClass)}}}`
    attrs.push(staticAndUser ? staticAndUser.slice(0, -1) + ` ${uiClass}"` : `class="${uiClass}"`)
  } else if (staticClass || dynamicClass) {
    const classAttr = transformVueTemplateClassBinding(staticClass, dynamicClass)
    if (classAttr) {
      attrs.push(classAttr)
    }
  }

  if (staticStyle || dynamicStyle || uiAttrs?.style) {
    const style = transformVueTemplateStyleBinding(staticStyle, dynamicStyle, context, uiAttrs?.style)
    if (style) attrs.push(style)
  }

  return attrs.length > 0 ? ` ${attrs.join(' ')}` : ''
}

/**
 * 转换 Vue template directive AST 节点。
 */
export function transformVueTemplateDirective(
  directive: VueTemplateDirective,
  result: TemplateTransformResult,
  context: TransformContext,
  tagName?: string,
  loops: readonly ModelLoop[] = [],
  eventMap?: Readonly<Record<string, string>>,
  write?: UiRootAttributes['modelWrite']
): string | string[] | null {
  const name = directive.name
  const arg = resolveStaticDirectiveArgument(directive.arg)
  const exp = directive.exp && !['on', 'html', 'slot'].includes(name)
    ? extractWxmlTemplateExpression(directive.exp, context)
    : ''

  if (isDynamicDirectiveArgument(directive.arg) && !arg && ['bind', 'on', 'model'].includes(name)) {
    if (name === 'model') return warnModel(result, directive, '不支持动态参数')
    recordUnsupportedTemplateFeatures(context, `dynamic v-${name} argument`)
    return null
  }

  switch (name) {
    case 'bind':
      if (!arg) {
        recordUnsupportedTemplateFeatures(context, 'v-bind object spread')
        return null
      }
      if (arg === 'class' || arg === 'key') {
        return null
      }
      return `${mapVueTemplateAttributeName(tagName, arg)}="{{${escapeAttributeExpression(exp || arg)}}}"`

    case 'on': {
      if (!arg) {
        recordUnsupportedTemplateFeatures(context, 'v-on object spread')
        return null
      }
      const modifiers = (directive.modifiers || []).map(readModifier)
      const unsupported = modifiers.filter((modifier: string) => !['stop', 'capture'].includes(modifier))
      if (unsupported.length > 0) {
        recordUnsupportedTemplateFeatures(context, ...unsupported.map((modifier: string) => `v-on.${modifier}`))
        return null
      }
      const key = resolveUiEventKey(eventMap, arg)
      const handler = extractVueTemplateExpression(directive.exp?.loc?.source ?? directive.exp, context)
      const nativeHandler = resolveNativeEventHandler(handler, context)
      const event = eventMap && Object.hasOwn(eventMap, key) ? eventMap[key]!
        : isNativeSfcEvent(context, tagName, arg) ? arg : mapVueTemplateEventName(arg)
      return nativeHandler
        ? transformVueTemplateEventHandler(event, nativeHandler, result, modifiers, isCustomComponentTag(tagName))
        : null
    }

    case 'if':
      return `wx:if="{{${escapeAttributeExpression(exp)}}}"`

    case 'else-if':
      return `wx:elif="{{${escapeAttributeExpression(exp)}}}"`

    case 'else':
      return 'wx:else'

    case 'show':
      return `hidden="{{!(${escapeAttributeExpression(exp)})}}"`

    case 'for':
      return null

    case 'model': {
      const modifiers = (directive.modifiers || []).map(readModifier)
      const custom = !write && isCustomComponentTag(tagName)
      const textInput = tagName === 'input' || tagName === 'textarea'
      if (!write && !custom && !textInput && !nativeChangeModelTags.has(tagName ?? '')) {
        return warnModel(result, directive, `不支持标签 <${tagName}>`)
      }
      if ((!custom && arg) || modifiers.some(modifier => !['trim', 'number'].includes(modifier) &&
        !(textInput && modifier === 'lazy'))) {
        warnModel(result, directive, '不支持此参数或修饰符')
        return exp && exp !== 'null' && !arg ? (write ? renderUiModelValue(exp, write) : renderVueTemplateModelValue(exp, tagName)) : null
      }
      if (custom && arg && !/^[\w-]+$/.test(arg)) return warnModel(result, directive, '不支持此参数')
      const raw = directive.exp?.loc?.source ?? getSimpleVueExpression(directive.exp) ?? ''
      const rawRoot = raw.trim().match(/^[a-zA-Z_$][\w$]*/)?.[0]
      const target = rawRoot && !isLoopAlias(rawRoot, loops) ? resolveModelTarget(exp, context) : undefined
      const indexed = loops.length ? resolveIndexedModel(exp, loops, context) : undefined
      if (indexed) return transformVueTemplateVModel(exp, result, modifiers, tagName, arg, indexed.target, indexed, write)
      if (!target) {
        warnModel(result, directive, '目标不是可写的原生数据路径')
        return exp && exp !== 'null' ? (write ? renderUiModelValue(exp, write) : renderVueTemplateModelValue(exp, tagName, arg)) : null
      }
      return transformVueTemplateVModel(exp, result, modifiers, tagName, arg, target, undefined, write)
    }

    case 'html':
      if (!directive.exp) recordUnsupportedTemplateFeatures(context, 'empty v-html')
      return null

    case 'slot':
      return null

    default:
      recordUnsupportedTemplateFeatures(context, `v-${name}`)
      return null
  }
}

function warnModel(result: TemplateTransformResult, directive: VueTemplateDirective, reason: string): null {
  (result.modelWarnings ??= []).push({ message: `模板降级: v-model ${reason}`, line: directive.loc?.start.line ?? 1 })
  return null
}

function resolveModelTarget(path: string, context: TransformContext): NativeModelHandler['target'] | undefined {
  if (!/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(path)) return undefined
  const [root, member] = path.split('.')
  if (!root) return undefined
  const type = context.reactiveVariables?.get(root)?.type
  if (type === 'ref' || (type === 'reactive' && member)) return type
  if (type === 'computed' && !member && context.computed[root]?.setter) return type
  if (!member && Object.hasOwn(context.props, root) && context.emits.includes(`update:${root}`)) return 'model'
  return undefined
}

function readModifier(modifier: string | { content: string }): string {
  return typeof modifier === 'string' ? modifier : modifier.content
}

function isDynamicDirectiveArgument(arg: VueTemplateExpression | undefined): boolean {
  return Boolean(arg && 'isStatic' in arg && arg.isStatic === false)
}

function resolveStaticDirectiveArgument(arg: VueTemplateExpression | undefined): string | undefined {
  if (!isDynamicDirectiveArgument(arg)) return getSimpleVueExpression(arg)
  const raw = arg?.loc?.source
  if (typeof raw !== 'string' || !raw.startsWith('[') || !raw.endsWith(']')) return undefined
  try {
    const literal = parseExpression(raw.slice(1, -1))
    if (literal.type === 'StringLiteral' && /^[\w:-]+$/.test(literal.value)) return literal.value
  } catch {}
  return undefined
}

function resolveNativeEventHandler(handler: string, context: TransformContext): string | null {
  try {
    const expression = parseExpression(handler)
    if (expression.type === 'Identifier') return expression.name
    if (expression.type === 'CallExpression' && expression.callee.type === 'Identifier') {
      if (expression.arguments.length === 1 && expression.arguments[0]?.type === 'Identifier' &&
        expression.arguments[0].name === '$event') return expression.callee.name
      if (expression.arguments.length === 0) return expression.callee.name
      const valid = expression.arguments.every(arg => {
        const source = handler.slice(arg.start ?? 0, arg.end ?? 0)
        return arg.type !== 'SpreadElement' && !/\$event\b/.test(source) &&
          validateWxmlExpression(source, context) === source
      })
      if (valid) return handler.trim()
    }
  } catch {}
  recordUnsupportedTemplateFeatures(context, 'complex v-on handler')
  return null
}

function escapeAttributeExpression(expression: string): string {
  return expression.replace(/"/g, '&quot;')
}

/** Vue compiler 会把静态 style 解析成 bind 指令，这里按原始属性文本恢复。 */
function restoreLegacyStaticStyleBinding(directive: VueTemplateDirective): string | null {
  if (directive.name !== 'bind') return null

  const arg = getSimpleVueExpression(directive.arg)
  if (arg !== 'style' || directive.rawName) return null

  const rawSource = directive.loc?.source
  if (typeof rawSource !== 'string') return null

  return restoreLegacyWxAttribute(rawSource, arg)
}

function restoreLegacyWxAttribute(rawSource: string, attrName: string): string | null {
  if (!rawSource.trimStart().startsWith(attrName)) return null

  const equalIndex = rawSource.indexOf('=')
  if (equalIndex === -1) return null

  const valueSource = rawSource.slice(equalIndex + 1).trim()
  const quote = valueSource[0]
  if ((quote !== '"' && quote !== "'") || valueSource[valueSource.length - 1] !== quote) {
    return null
  }

  return valueSource.slice(1, -1)
}

/**
 * 合并静态 style 与 Vue `:style` 对象字面量，避免输出 `style="{{{...}}}"`。
 */
function transformVueTemplateStyleBinding(staticStyle: string, dynamicStyle: string, context: TransformContext, leadingStyle?: string): string {
  const segments = [
    leadingStyle ?? '',
    staticStyle.trim(),
    formatDynamicStyleExpression(dynamicStyle, context)
  ].filter(Boolean)

  return segments.length ? `style="${joinStyleSegments(segments)}"` : ''
}

function formatDynamicStyleExpression(expression: string, context: TransformContext): string {
  if (!expression.trim()) return ''
  try {
    return renderStyleExpression(parseExpression(expression), expression, context)
  } catch {
    return ''
  }
}

function renderStyleExpression(node: Expression, source: string, context: TransformContext, arrayEntry = false): string {
  if (node.type === 'ArrayExpression') {
    return joinStyleSegments(node.elements.flatMap(element =>
      element && element.type !== 'SpreadElement' ? [renderStyleExpression(element, source, context, true)] : []
    ).filter(Boolean))
  }

  if (node.type === 'StringLiteral') return escapeAttributeExpression(node.value)
  if (node.type === 'NullLiteral') return ''

  if (node.type === 'ObjectExpression') {
    return node.properties.flatMap(property => {
      if (property.type !== 'ObjectProperty' || property.computed || !isExpression(property.value)) return []
      const name = property.key.type === 'Identifier' ? property.key.name
        : property.key.type === 'StringLiteral' ? property.key.value : ''
      if (!/^[-a-zA-Z][\w-]*$/.test(name)) return []
      const cssName = name.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)
      const value = property.value.type === 'NumericLiteral'
        ? String(property.value.value)
        : renderStyleExpression(property.value, source, context)
      return value ? [`${cssName}: ${value};`] : []
    }).join(' ')
  }

  const value = source.slice(node.start ?? 0, node.end ?? 0)
  if (arrayEntry && typeof context.data?.[value] !== 'string') {
    recordUnsupportedTemplateFeatures(context, 'non-string v-bind:style array entry')
    return ''
  }
  return `{{${escapeAttributeExpression(value)}}}`
}

function joinStyleSegments(segments: string[]): string {
  return segments
    .map((segment, index) => {
      const trimmed = segment.trim()
      if (index < segments.length - 1 && trimmed && !trimmed.endsWith(';')) {
        return `${trimmed};`
      }
      return trimmed
    })
    .join(' ')
}

/** 将 Vue/HTML 源属性名收敛为微信原生属性名。 */
function mapVueTemplateAttributeName(tagName: string | undefined, attrName: string | undefined): string {
  if (tagName === 'a' && attrName === 'href') {
    return 'url'
  }

  return attrName || ''
}
