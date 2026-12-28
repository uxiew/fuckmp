import { resolveScopedSlots } from './vue-template-scoped-slots.js'
/**
 * Vue template transformer AST rendering helpers.
 */

import { parseExpression } from '@babel/parser'
import { getSimpleVueExpression, type VueTemplateDirective, type VueTemplateElement, type VueTemplateFor, type VueTemplateIf, type VueTemplateNode, type VueTemplateProp } from '@/parser/vue-template-ast.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/index.js'
import { lowerInlineUpdate } from './vue-template-inline-update.js'
import type { TransformContext } from '@/types/index.js'
import type { NativeModelHandler, TemplateTransformResult } from './template-transformer.js'
import {
  extractVueTemplateExpression,
  extractWxmlTemplateExpression,
  renderWxsEvent,
  isVueTemplateSelfClosingTag,
  mapVueTemplateEventName,
  resolveVueTemplateForKeyExpression,
  transformVueTemplateEventHandler,
  transformVueTemplateInterpolationNode,
  transformVueTemplateTextNode,
  transformVueTemplateTagName,
  transformVueTemplateVModel,
  renderUiModelValue,
  renderVueTemplateModelValue
} from './vue-template-node-utils.js'
import { createModelLoop, isLoopAlias, resolveIndexedModel, type ModelLoop } from './vue-template-model-path.js'
import { isCustomComponentTag, isDynamicDirectiveArgument, nativeChangeModelTags, resolveStaticDirectiveArgument } from './vue-template-node-basic-utils.js'
import { validateWxmlExpression } from './wxml-expression-utils.js'
import { renderUiElement, type UiRootAttributes } from './ui/render.js'
import { resolveUiTag } from './ui/registry.js'
import { collectInlineUiEvents, resolveUiEventKey } from './ui/events.js'
import type { UiSelection } from './ui/group-selection.js'
import { applyUiItemClass } from './ui/item-class.js'
import { renderLiteralWxmlText } from './wxml-literals.js'
import { renderHtmlFormModel } from './vue-template-html-forms.js'
import { expandInlineSfc, getInlineSfc } from './sfc-inline.js'
import { isNativeSfcEvent } from './sfc-native-events.js'
import { renderNativeSlotPresence, renderSlotOutlet, renderStaticSlotTemplate, resolveStaticSlotTemplateName, staticSlotOutletName } from './vue-template-slot-fallback.js'
import { transformVueTemplateClassBinding, transformVueTemplateStyleBinding } from './wxml-binding-normalization.js'
import { restoreLegacyStaticStyleBinding } from './template-transformer-attribute-utils.js'
import { getSfcCssBindings } from './sfc-css-bindings.js'
import { addTemplateRefClass, isTemplateRefProp, registerNativeTemplateRef, stripVirtualTemplateRefs } from './vue-template-refs.js'
import { getDynamicSelectorEvent, isDynamicComponentTag, renderDynamicComponent } from './vue-template-dynamic-components.js'
import { expandStaticObjectBindings, readLoopPattern, rewriteLoopChild } from './vue-template-static-lowering.js'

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
  selection: UiSelection | null = null, itemClass?: string, root = false
): string {
  if (!node) return ''
  const renderChild: VueTemplateChildRenderer = (child, scope = selection, item) => transformVueTemplateASTNode(child, result, context, loops, scope, item)
  const renderItem = (child: VueTemplateNode) => transformVueTemplateASTNode(child, result, context, loops, selection, itemClass, root || node.type === 0)

  switch (node.type) {
    case 1: // ELEMENT
      if (isDynamicComponentTag(node.tag)) return renderDynamicComponent(node, result, context, renderItem)
      if (itemClass && node.tag === 'block') {
        return transformVueTemplateElementNode(node, result, context, renderItem, loops, selection)
      }
      return applyUiItemClass(transformVueTemplateElementNode(node, result, context, renderChild, loops, selection, root), itemClass)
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
      const pattern = readLoopPattern(node, context)
      const loop = pattern ? { ...node, children: node.children.map(child => rewriteLoopChild(child, pattern.item, pattern.bindings)) as typeof node.children } : node
      const { item, index } = getForAliases(loop, pattern?.item)
      const source = extractWxmlTemplateExpression(node.source, context)
      const nestedLoops = [...loops, createModelLoop(item, index, source, loops)]
      return transformVueTemplateForNode(loop, context,
        child => transformVueTemplateASTNode(child, result, context, nestedLoops, selection, itemClass, root), pattern)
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
  renderChild: VueTemplateChildRenderer,
  pattern = readLoopPattern(node, context)
): string {
  const source = extractWxmlTemplateExpression(node.source, context)
  const { item: valueAlias, index: keyAlias } = getForAliases(node, pattern?.item)
  if (!/^[\w$]+$/.test(valueAlias) || !/^[\w$]+$/.test(keyAlias)) {
    recordUnsupportedTemplateFeatures(context, 'v-for destructured alias')
    return ''
  }
  const keyExpression = resolveVueTemplateForKeyExpression(node, valueAlias, context, pattern?.bindings)
  const data = context.data?.[source]
  if (node.objectIndexAlias || source.trimStart().startsWith('{') ||
      (data !== null && typeof data === 'object' && !Array.isArray(data))) {
    warnUnsupported(context, 'v-for object enumeration', node.loc?.start?.line)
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

function getForAliases(node: VueTemplateFor, item?: string) {
  return {
    item: item ?? node.valueAlias?.loc?.source ?? getSimpleVueExpression(node.valueAlias) ?? 'item',
    index: node.keyAlias?.loc?.source ?? getSimpleVueExpression(node.keyAlias) ?? `__fmpIndex${node.loc?.start?.offset ?? 0}`
  }
}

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
  selection: UiSelection | null = null,
  root = false
): string {
  let inline = getInlineSfc(context, node)
  const props = expandStaticObjectBindings(node.props, name => mapVueTemplateAttributeName(node.tag, name))
  if (props !== node.props) node = { ...node, props }
  const isVirtual = /^(?:block|slot|template|component|teleport|router-view|routerview|transition|keep-alive|keepalive|suspense)$/i.test(node.tag) ||
    Boolean(inline) || resolveUiTag(node.tag, context) !== undefined
  if (isVirtual) node = stripVirtualTemplateRefs(node, result, isTemplateRefProp)
  if (/^(?:Teleport|teleport|RouterView|router-view|Transition|transition|KeepAlive|keep-alive|Suspense|suspense)$/.test(node.tag)) {
    const tag = node.tag.toLowerCase()
    const message = tag === 'teleport' ? '模板降级: Teleport 无法跨微信原生节点移动，内容保留在原处' :
      tag === 'transition' ? '模板降级: 微信原生不支持 Vue Transition 过渡，内容直接渲染' :
      tag === 'keepalive' || tag === 'keep-alive' ? '模板降级: 微信原生不支持 Vue KeepAlive 组件缓存，内容直接渲染' :
      tag === 'suspense' ? '模板降级: 微信原生不支持 Vue Suspense 异步边界，内容直接渲染' :
      '模板降级: RouterView 不提供 Vue Router 视图，请在配置中声明微信小程序页面'
    ;(result.eventWarnings ??= []).push({ line: node.loc.start.line, message })
    return tag === 'router-view' || tag === 'routerview' ? '' : node.children.map(child => renderChild(child)).join('')
  }
  if (!inline) resolveScopedSlots(node, context, result)
  while (inline) {
    resolveScopedSlots(node, context, result, inline.filename)
    node = expandInlineSfc(node, inline, result, context)
    inline = getInlineSfc(context, node)
  }
  if (node.tag === 'slot') {
    const name = staticSlotOutletName(node)
    const props = name === 'default' ? node.props.filter(prop => prop.type !== 6 || prop.name !== 'name') : node.props
    const attributes = transformVueTemplateElementProps(props, result, context, 'slot', loops, undefined, undefined, root)
    return renderSlotOutlet(node, `<slot${attributes}></slot>`, name, context, result, renderChild)
  }
  const staticSlotName = resolveStaticSlotTemplateName(node)
  if (staticSlotName) return renderStaticSlotTemplate(node, staticSlotName, context, child => renderChild(child))

  const form = renderHtmlFormModel(node, result, context, (props, tag, modelWrite, inheritStyle = true) =>
    transformVueTemplateElementProps(props, result, context, tag, loops, modelWrite && {
      className: '', dynamicClass: '', style: '', modelWrite
    }, undefined, root && inheritStyle))
  if (typeof form === 'string') return form
  if (form === null) {
    const model = node.props.find(prop => prop.type === 7 && prop.name === 'model')
    if (model?.type === 7) warnModel(result, model, `<${node.tag}> 需要布尔 checkbox、静态 radio 值或静态单选 option 列表`)
    node = { ...node, props: node.props.filter(prop => prop !== model) }
  }

  return renderUiElement(node, context, result, renderChild, (props, tag, attrs, events) =>
    transformVueTemplateElementProps(props, result, context, tag, loops, attrs, events, root), renderElement, selection
  ) ?? renderElement(node.tag)

  function renderElement(sourceTag: string, events?: Readonly<Record<string, string>>): string {
    const tagName = transformVueTemplateTagName(sourceTag)
    const attributes = transformVueTemplateElementProps(node.props || [], result, context, sourceTag, loops, undefined, events, root) +
      renderNativeSlotPresence(node, sourceTag, context)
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
  eventMap?: Readonly<Record<string, string>>,
  root = false
): string {
  const attrs: string[] = []
  let staticClass = ''
  let dynamicClass = ''
  let staticStyle = ''
  let dynamicStyle = ''
  const directives = props.filter(prop => prop.type === 7)
  const on = directives.filter(prop => prop.name === 'on')
  const needsEventWrappers = on.some(prop => prop.modifiers?.some(modifier => ['once', 'prevent', 'self'].includes(readModifier(modifier))))
  const hasComponentEmit = on.some(prop => isNativeSfcEvent(context, tagName, resolveStaticDirectiveArgument(prop.arg) ?? ''))
  const hasModelListener = on.length > 0 && directives.some(prop => prop.name === 'model')
  const uiEvents = needsEventWrappers || hasModelListener || hasComponentEmit || uiAttrs && (uiAttrs.modelWrite || eventMap && !isCustomComponentTag(tagName))
    ? collectInlineUiEvents() : undefined

  let refClass = ''
  props.forEach(prop => {
    if (isTemplateRefProp(prop)) {
      const marker = registerNativeTemplateRef(prop, result, context, tagName, loops.map(loop => loop.index.alias), attrs)
      if (marker) refClass += ' ' + marker
      return
    }
    if (prop.type === 6) {
      if (prop.name === 'class') {
        staticClass = prop.value?.content || ''
      } else if (prop.name === 'style') {
        staticStyle = prop.value?.content || ''
      } else {
        const attrName = mapVueTemplateAttributeName(tagName, prop.name)
        if ((prop.value === undefined || prop.value.content === '') && isNativeBooleanAttr(tagName, attrName)) {
          attrs.push(`${attrName}="{{true}}"`)
        } else if (prop.value === undefined && isCustomComponentTag(tagName)) {
          attrs.push(attrName)
        } else {
          attrs.push(`${attrName}="${prop.value?.content || ''}"`)
        }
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
          dynamicStyle = extractWxmlTemplateExpression(prop.exp, context, prop.loc?.start?.line, true)
        }
        return
      }

      if (arg === 'class') {
        dynamicClass = extractWxmlTemplateExpression(prop.exp, context)
        return
      }

      const transformed = transformVueTemplateDirective(prop, result, context, tagName, loops, eventMap, uiAttrs?.modelWrite)
      if (uiEvents && transformed && (prop.name === 'on' || prop.name === 'model')) {
        const event = resolveStaticDirectiveArgument(prop.arg) ?? ''
        const payload = prop.name !== 'on' ? false : isNativeSfcEvent(context, tagName, event) ? 'detail' :
          resolveUiEventKey(eventMap, event) === 'update:modelValue' && !!eventMap?.['update:modelValue']
        attrs.push(...uiEvents.add(Array.isArray(transformed) ? transformed : [transformed], prop.name === 'model', payload,
          prop.name === 'on' ? (prop.modifiers || []).map(readModifier) : []))
        return
      }
      if (Array.isArray(transformed)) {
        attrs.push(...transformed)
      } else if (transformed) {
        attrs.push(transformed)
      }
    }
  })
  if (uiEvents) attrs.push(...uiEvents.render(result, context, loops))

  if (uiAttrs?.className) staticClass = [uiAttrs.className, staticClass].filter(Boolean).join(' ')
  if (uiAttrs?.dynamicClass) {
    const staticAndUser = transformVueTemplateClassBinding(staticClass, dynamicClass, result, context)
    const uiClass = `{{${escapeAttributeExpression(uiAttrs.dynamicClass)}}}`
    attrs.push(staticAndUser ? staticAndUser.slice(0, -1) + ` ${uiClass}"` : `class="${uiClass}"`)
  } else if (staticClass || dynamicClass) {
    const classAttr = transformVueTemplateClassBinding(staticClass, dynamicClass, result, context)
    if (classAttr) {
      attrs.push(classAttr)
    }
  }

  addTemplateRefClass(attrs, refClass)
  const leadingStyle = (root ? Array.from(getSfcCssBindings(context) ?? [], ([expression, name]) =>
    `${name}:{{${escapeAttributeExpression(extractWxmlTemplateExpression(expression, context))}}};`).join('') : '') +
    (uiAttrs?.style ?? '')
  if (staticStyle || dynamicStyle || leadingStyle) {
    const style = transformVueTemplateStyleBinding(staticStyle, dynamicStyle, result, context, leadingStyle)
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

  const directiveLine = directive.loc?.start?.line
  if (isDynamicDirectiveArgument(directive.arg) && !arg && ['bind', 'on', 'model'].includes(name)) {
    if (name === 'model') return warnModel(result, directive, '不支持动态参数')
    warnUnsupported(context, `dynamic v-${name} argument`, directiveLine)
    return null
  }

  switch (name) {
    case 'bind': {
      if (!arg) {
        warnUnsupported(context, 'v-bind object spread', directiveLine)
        return null
      }
      if (arg === 'class' || arg === 'key') {
        return null
      }
      const binding = exp.trim()
      const padded = binding.startsWith('{') && binding.endsWith('}') && !arg.startsWith('data-') ? ` ${binding} ` : exp || arg
      return `${mapVueTemplateAttributeName(tagName, arg)}="{{${escapeAttributeExpression(padded)}}}"`
    }

    case 'on': {
      if (!arg) {
        warnUnsupported(context, 'v-on object spread', directiveLine)
        return null
      }
      const source = getDynamicSelectorEvent(context, directive.loc?.start?.offset) ?? directive.exp?.loc?.source
      const raw = source ?? getSimpleVueExpression(directive.exp) ?? ''
      const receiver = /^\s*([\w$]+)\s*[.[]/.exec(raw)?.[1]
      const modifiers = (directive.modifiers || []).map(readModifier)
      if (receiver && context.templateWxsModules?.has(receiver)) {
        const event = eventMap?.[resolveUiEventKey(eventMap, arg)] ?? mapVueTemplateEventName(arg)
        const binding = renderWxsEvent(raw, tagName, modifiers, event)
        if (binding) return binding
        ;(result.eventWarnings ??= []).push({
          line: directive.loc?.start.line ?? 1,
          message: `事件监听降级: @${arg} 的 WXS 处理器仅支持原生元素上的模块成员（可用 .stop 或 .capture）：${receiver}`
        })
        return null
      }
      const unsupported = modifiers.filter(modifier => !['stop', 'capture', 'once', 'prevent', 'self'].includes(modifier) ||
        modifier === 'self' && isCustomComponentTag(tagName) ||
        modifier === 'once' && loops.length > 0)
      if (unsupported.length > 0) {
        recordUnsupportedTemplateFeatures(context, ...modifiers.filter(modifier => !['stop', 'capture'].includes(modifier))
          .map(modifier => `v-on.${modifier}`))
        return null
      }
      const key = resolveUiEventKey(eventMap, arg)
      const handler = extractVueTemplateExpression(source ?? directive.exp, context)
      const custom = isCustomComponentTag(tagName)
      const emitted = isNativeSfcEvent(context, tagName, arg)
      const nativeHandler = (source && (!custom || emitted) && lowerInlineUpdate(source, context, result, loops)) ||
        resolveNativeEventHandler(handler, context)
      if (modifiers.includes('prevent')) {
        ;(result.eventWarnings ??= []).push({
          line: directive.loc?.start.line ?? 1,
          message: '事件监听降级: v-on.prevent 保留处理器；仅在原生事件提供 preventDefault 时可阻止默认行为'
        })
      }
      if (!nativeHandler && (custom || /\b[\w$]+\s*\.\s*(?:push|replace|back)\s*\(/.test(handler))) {
        ;(result.eventWarnings ??= []).push({
          line: directive.loc?.start.line ?? 1,
          message: `事件监听降级: <${tagName}> 的 @${arg} 不支持此内联表达式`
        })
      }
      const event = eventMap && Object.hasOwn(eventMap, key) ? eventMap[key]!
        : emitted ? arg : mapVueTemplateEventName(arg)
      return nativeHandler
        ? transformVueTemplateEventHandler(event, nativeHandler, result, modifiers, custom && !emitted)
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
      if ((!custom && arg) || modifiers.some(modifier => custom ? !/^[\w-]+$/.test(modifier) :
        !['trim', 'number'].includes(modifier) && !(textInput && modifier === 'lazy'))) {
        warnModel(result, directive, '不支持此参数或修饰符')
        return exp && exp !== 'null' && !arg ? (write ? renderUiModelValue(exp, write) : renderVueTemplateModelValue(exp, tagName)) : null
      }
      if (custom && arg && !/^[\w-]+$/.test(arg)) return warnModel(result, directive, '不支持此参数')
      const raw = directive.exp?.loc?.source ?? getSimpleVueExpression(directive.exp) ?? ''
      const rawRoot = raw.trim().match(/^[a-zA-Z_$][\w$]*/)?.[0]
      const target = rawRoot && !isLoopAlias(rawRoot, loops) ? resolveModelTarget(exp, context) : undefined
      const indexed = resolveIndexedModel(exp, loops, context)
      if (indexed) return transformVueTemplateVModel(exp, result, context, modifiers, tagName, arg, indexed.target, indexed, write)
      if (!target) {
        warnModel(result, directive, '目标不是可写的原生数据路径')
        return exp && exp !== 'null' ? (write ? renderUiModelValue(exp, write) : renderVueTemplateModelValue(exp, tagName, arg)) : null
      }
      return transformVueTemplateVModel(exp, result, context, modifiers, tagName, arg, target, undefined, write)
    }

    case 'html':
      if (!directive.exp) recordUnsupportedTemplateFeatures(context, 'empty v-html')
      return null

    case 'slot':
      return null

    default:
      warnUnsupported(context, `v-${name}`, directiveLine)
      return null
  }
}

function warnUnsupported(context: TransformContext, capability: string, line?: number): void {
  recordUnsupportedTemplateFeatures(context, { capability, ...(line !== undefined && { line }) })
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

/** 将 Vue/HTML 源属性名收敛为微信原生属性名。 */
function mapVueTemplateAttributeName(tagName: string | undefined, attrName: string | undefined): string {
  if (tagName === 'a' && attrName === 'href') {
    return 'url'
  }

  return attrName || ''
}

function isNativeBooleanAttr(tag: string | undefined, name: string): boolean {
  return name === 'hidden' || tag === 'text' && ['selectable', 'user-select', 'decode'].includes(name) ||
    tag === 'button' && ['disabled', 'loading', 'plain'].includes(name) ||
    ['input', 'textarea', 'switch', 'checkbox', 'radio', 'slider'].includes(tag ?? '') && name === 'disabled' ||
    ['input', 'textarea'].includes(tag ?? '') && ['focus', 'auto-focus'].includes(name) ||
    ['checkbox', 'radio', 'switch'].includes(tag ?? '') && name === 'checked'
}
