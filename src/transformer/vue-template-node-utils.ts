/**
 * Vue AST 模板节点转换的无状态工具函数。
 *
 * 这些 helper 只依赖传入参数，不持有 `VueTemplateTransformer` 实例状态，
 * 便于让主转换器聚焦 AST 遍历与上下文流转。
 */
import { getSimpleVueExpression, type VueExpressionSource, type VueTemplateElement, type VueTemplateExpression, type VueTemplateFor, type VueTemplateInterpolation, type VueTemplateText } from '@/parser/vue-template-ast.js'
import { logger, recordUnsupportedTemplateFeatures } from '@/utils/index.js'
import { EVENT_MAP, TAG_MAP } from './template-constants.js'
import type { NativeModelHandler, TemplateTransformResult } from './template-transformer.js'
import type { UiRootAttributes } from './ui/render.js'
import type { TransformContext } from '@/types/index.js'
import { applyPropAccessMappingsToTemplate } from './prop-access-mapping.js'
import { validateWxmlExpression } from './wxml-expression-utils.js'
import {
  buildDynamicClassExpression,
  isCustomComponentTag,
  formatVueTemplateEventDataArgument,
  getVueTemplateEventDataArgumentType,
  parseVueTemplateEventArguments,
  renderVueTemplateComponentModelValue,
  toKebabCase,
  transformVueTemplateComponentVModel
} from './vue-template-node-basic-utils.js'

const SELF_CLOSING_TEMPLATE_TAGS = ['input', 'image', 'icon', 'progress', 'slider', 'switch']

export function resolveStaticSlotTemplateName(node: VueTemplateElement): string | null {
  if (node.tag !== 'template') return null
  const slot = node.props.find(prop => prop.type === 7 && prop.name === 'slot')
  if (slot?.type !== 7 || slot.exp || (slot.arg && 'isStatic' in slot.arg && slot.arg.isStatic === false)) return null
  return getSimpleVueExpression(slot.arg) || 'default'
}

/**
 * 将 Vue/HTML 标签名转换为微信小程序目标标签名。
 */
export function transformVueTemplateTagName(tagName: string): string {
  if (/^[A-Z]/.test(tagName)) {
    return toKebabCase(tagName)
  }

  return TAG_MAP[tagName.toLowerCase() as keyof typeof TAG_MAP] || tagName
}

/**
 * 转换 Vue AST 文本节点。
 */
export function transformVueTemplateTextNode(node: VueTemplateText): string {
  return node.content || ''
}

/**
 * 转换 Vue AST 插值节点为 WXML moustache 表达式。
 */
export function transformVueTemplateInterpolationNode(node: VueTemplateInterpolation, context?: TransformContext): string {
  if (!node.content) return ''

  if (node.content.type === 4 && node.content.content) {
    return `{{${extractWxmlTemplateExpression(node.content, context)}}}`
  }

  if (node.content.type === 8) {
    if (node.content.loc?.source) {
      return `{{${extractWxmlTemplateExpression(node.content.loc.source, context)}}}`
    }

    if (node.content.children) {
      const expressions = node.content.children
        .filter(child => typeof child === 'object' && child.type === 4)
        .map(getSimpleVueExpression)
        .join('')

      if (expressions) {
        return `{{${extractWxmlTemplateExpression(expressions, context)}}}`
      }
    }
  }

  if (node.content.loc?.source) {
    return `{{${extractWxmlTemplateExpression(node.content.loc.source, context)}}}`
  }

  return ''
}

/**
 * 提取 Vue AST 表达式内容，移除 `_ctx.` 前缀并应用 props 别名映射。
 */
export function extractVueTemplateExpression(exp: VueExpressionSource | string | undefined, context?: TransformContext): string {
  let expression = ''

  if (typeof exp === 'string') {
    expression = exp
  } else if (exp?.content) {
    expression = exp.content
  } else if (exp?.loc?.source) {
    expression = exp.loc.source
  }

  if (expression.startsWith('_ctx.')) {
    expression = expression.substring(5)
  }

  expression = applyPropAccessMappingsToTemplate(expression, context)

  // 将 JS 方法调用转换为 WXS 辅助函数（WXML 不支持方法调用）
  expression = transformJSMethodsToWXS(expression, context)

  return expression
}

export function extractWxmlTemplateExpression(exp: VueTemplateExpression | string | undefined, context?: TransformContext): string {
  return validateWxmlExpression(extractVueTemplateExpression((typeof exp === 'string' ? exp : exp?.loc?.source || exp), context), context)
}

/**
 * 从 `v-for` 子节点上的 `:key` 推断 WXML `wx:key` 表达式。
 */
export function resolveVueTemplateForKeyExpression(
  node: VueTemplateFor,
  valueAlias: string,
  context?: TransformContext
): string | undefined {
  const firstChild = node.children?.[0]
  const keyProp = firstChild && 'props' in firstChild
    ? firstChild.props?.find(prop => prop.type === 7 && prop.name === 'bind' && getSimpleVueExpression(prop.arg) === 'key')
    : undefined

  const rendered = node.codegenNode?.children?.arguments?.[1]?.returns
  const props = rendered?.type === 13 ? rendered.props : undefined
  const templateKey = props?.type === 15
    ? props.properties.find(property => getSimpleVueExpression(property.key) === 'key')?.value
    : undefined
  const key = (keyProp?.type === 7 ? keyProp.exp : undefined) ?? templateKey
  if (!key) return undefined

  const fullKeyExpression = extractVueTemplateExpression(key, context)

  if (fullKeyExpression === valueAlias) return '*this'

  const parts = fullKeyExpression.split('.')
  if (parts.length === 2 && parts[0] === valueAlias && /^[\w$]+$/.test(parts[1] || '')) {
    return parts[1]
  }

  if (context) recordUnsupportedTemplateFeatures(context, 'non-native v-for key')
  return undefined
}

/**
 * 判断 Vue AST 元素是否应输出为 WXML 自闭合标签。
 */
export function isVueTemplateSelfClosingTag(tagName: string, children: string): boolean {
  return SELF_CLOSING_TEMPLATE_TAGS.includes(tagName) && !children.trim()
}

/**
 * 转换 Vue class 绑定为 WXML class 属性。
 */
export function transformVueTemplateClassBinding(staticClass: string, dynamicClass: string): string {
  if (!staticClass && !dynamicClass) return ''

  if (staticClass && !dynamicClass) {
    return `class="${staticClass}"`
  }

  const dynamicExpression = buildDynamicClassExpression(dynamicClass)
  const classExpression = staticClass && dynamicExpression
    ? `'${staticClass.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' + ' ' + (${dynamicExpression})`
    : dynamicExpression || `'${staticClass}'`

  return `class="{{${classExpression.replace(/"/g, '&quot;')}}}"`
}

/**
 * 映射 Vue 事件名到微信小程序事件名。
 */
export function mapVueTemplateEventName(eventName: string): string {
  return EVENT_MAP[eventName as keyof typeof EVENT_MAP] || eventName
}

/**
 * 转换事件处理器，并把带参数调用转换为 bind + data-arg 属性组合。
 */
export function transformVueTemplateEventHandler(
  eventName: string,
  expression: string,
  result: TemplateTransformResult,
  modifiers: string[] = [],
  isCustomComponentEvent = false
): string | string[] {
  const eventBindingPrefix = getVueTemplateEventBindingPrefix(modifiers)
  const functionCallMatch = expression.match(/^([\w$]+)\s*\(\s*([\s\S]+)\s*\)$/)

  if (!functionCallMatch) {
    result.eventHandlers.set(expression, expression)
    if (isCustomComponentEvent) {
      result.customEventHandlers?.add(expression)
    }
    return `${eventBindingPrefix}${eventName}="${expression}"`
  }

  const [, functionName, argsString] = functionCallMatch

  if (!functionName || !argsString) {
    result.eventHandlers.set(expression, expression)
    return `${eventBindingPrefix}${eventName}="${expression}"`
  }

  const args = parseVueTemplateEventArguments(argsString)
  const dataAttrs = args.map((arg, index) =>
    `data-arg${index}="${formatVueTemplateEventDataArgument(arg)}"`
  )

  result.eventHandlers.set(functionName, functionName)

  const eventBinding = `${eventBindingPrefix}${eventName}="${functionName}"`
  if (args.length > 0 && result.datasetEventHandlers) {
    result.datasetEventHandlers.add(functionName)
    dataAttrs.push(`data-fmp-args="${args.map(getVueTemplateEventDataArgumentType).join('')}"`)
  }
  return dataAttrs.length > 0 ? [eventBinding, ...dataAttrs] : eventBinding
}

/**
 * 根据 Vue 事件修饰符选择微信原生事件绑定前缀。
 */
function getVueTemplateEventBindingPrefix(modifiers: string[]): string {
  const hasCapture = modifiers.includes('capture')
  const hasStop = modifiers.includes('stop')

  if (hasCapture && hasStop) return 'capture-catch:'
  if (hasCapture) return 'capture-bind:'
  if (hasStop) return 'catch:'
  return 'bind:'
}

/**
 * 转换 v-model 指令为原生属性和事件绑定。
 */
export function transformVueTemplateVModel(
  expression: string,
  result: TemplateTransformResult,
  modifiers: string[] = [],
  elementType?: string,
  modelArg?: string,
  target: NativeModelHandler['target'] = 'ref',
  indexed?: { segments: Array<string | number>; indices: string[] },
  write?: UiRootAttributes['modelWrite']
): string[] {
  const custom = !write && isCustomComponentTag(elementType)
  let handlerPrefix = '_handleInput'
  let eventType = modifiers.includes('lazy') ? 'bindblur' : 'bindinput'

  if (write) {
    handlerPrefix = '_handleUiModel'
    eventType = `bind:${write.event}`
  } else if (custom) {
    handlerPrefix = '_handleUpdate'
  } else if (elementType === 'radio-group') {
    handlerPrefix = '_handleRadio'
    eventType = 'bindchange'
  } else if (elementType === 'checkbox-group') {
    handlerPrefix = '_handleCheckbox'
    eventType = 'bindchange'
  } else if (elementType === 'picker') {
    handlerPrefix = '_handlePicker'
    eventType = 'bindchange'
  } else if (elementType === 'switch' || elementType === 'slider') {
    eventType = 'bindchange'
  } else if (modifiers.includes('number')) {
    handlerPrefix = '_handleNumberInput'
  } else if (modifiers.includes('trim')) {
    handlerPrefix = '_handleTrimInput'
  }

  const binding = { path: expression, target, detailValue: !custom, ...(indexed && { indexedSegments: indexed.segments }),
    trim: modifiers.includes('trim'), number: modifiers.includes('number'), ...(write && { uiValue: write.value }) }
  const handlers = result.modelHandlers ??= new Map()
  const base = `${handlerPrefix}_${expression.replace(/[^\w$]/g, '_')}`
  let inputHandler = base
  for (let suffix = 2; result.eventHandlers.has(inputHandler); suffix++) {
    const existing = handlers.get(inputHandler)
    if (!write && !indexed && existing && !existing.uiValue && !existing.indexedSegments && existing.path === binding.path && existing.target === target &&
      existing.detailValue === binding.detailValue && existing.trim === binding.trim &&
      existing.number === binding.number) break
    inputHandler = `${base}_${suffix}`
  }
  handlers.set(inputHandler, binding)
  const indexAttrs = indexed?.indices.map((alias, i) => `data-fmp-model-i${i}="{{${alias}}}"`) ?? []
  if (custom) return [...transformVueTemplateComponentVModel(expression, result, modelArg, inputHandler), ...indexAttrs]
  result.eventHandlers.set(inputHandler, inputHandler)

  return [
    ...(write ? [...renderUiModelValue(expression, write), ...(write.dataAttr ? [write.dataAttr] : [])]
      : [renderVueTemplateModelValue(expression, elementType)]),
    `${eventType}="${inputHandler}"`,
    ...indexAttrs
  ]
}

export function renderUiModelValue(expression: string, { attribute }: NonNullable<UiRootAttributes['modelWrite']>): string[] {
  return attribute ? [`${attribute}="{{${expression.replace(/"/g, '&quot;')}}}"`] : []
}

export function renderVueTemplateModelValue(expression: string, elementType?: string, modelArg?: string): string {
  const escaped = expression.replace(/"/g, '&quot;')
  if (isCustomComponentTag(elementType)) return renderVueTemplateComponentModelValue(escaped, modelArg)
  return `${elementType === 'switch' ? 'checked' : 'value'}="{{${escaped}}}"`
}

/**
 * 在 Vue 模板 AST 不可用时执行保守字符串回退转换。
 */
export function transformVueTemplateFallbackString(source: string, result: TemplateTransformResult): string {
  logger.warn(`使用字符串回退处理`)

  let wxml = source
  wxml = wxml.replace(/\sv-model(?=[:.\s=/>])[^\s=/>]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g, (match, offset: number) => {
    const line = source.slice(0, offset + match.indexOf('v-model')).split('\n').length
    ;(result.modelWarnings ??= []).push({ message: '模板降级: 无法分析 v-model 绑定', line })
    return ''
  })

  const tagReplacements = [
    ['<div', '<view'],
    ['</div>', '</view>'],
    ['<span', '<text'],
    ['</span>', '</text>'],
    ['<img', '<image'],
    ['<p', '<text'],
    ['</p>', '</text>']
  ]

  tagReplacements.forEach(([from, to]) => {
    wxml = wxml.replace(new RegExp(from as string, 'g'), to as string)
  })

  wxml = wxml.replace(/\sv-if=/g, ' wx:if=')
  wxml = wxml.replace(/\sv-else-if=/g, ' wx:elif=')
  wxml = wxml.replace(/\sv-else\b/g, ' wx:else')
  wxml = wxml.replace(/\sv-for=/g, ' wx:for=')
  wxml = wxml.replace(/\sv-show=/g, ' hidden=')
  wxml = wxml.replace(/@(\w+)=/g, 'bind:$1=')
  wxml = wxml.replace(/:(\w+)=/g, '$1=')

  return wxml
}

/**
 * 将 WXML 不支持的 JS 方法调用转换为 WXS 辅助函数调用。
 *
 * 例如：`selectedChannels.includes('email')` → `wxsH.includes(selectedChannels, 'email')`
 *
 * 支持的转换：
 * - `arr.includes(val)` → `wxsH.includes(arr, val)`
 * - `str.indexOf(val)` → `wxsH.indexOf(str, val)`
 * - `val.toString()` → `wxsH.toString(val)`
 * - `str.startsWith(val)` → `wxsH.startsWith(str, val)`
 * - `str.endsWith(val)` → `wxsH.endsWith(str, val)`
 */
export function transformJSMethodsToWXS(expression: string, context?: TransformContext): string {
  if (!expression) return expression

  // 匹配 obj.method(args) 模式，obj 可以是链式属性访问如 a.b.c
  const methodPattern = /(\b[\w.]+)\.(?:includes|indexOf|toString|startsWith|endsWith)\s*\(/g

  if (!methodPattern.test(expression)) return expression

  // 标记需要 WXS 辅助模块
  if (context) {
    context._needsWxsHelpers = true
  }

  // 重置 lastIndex
  methodPattern.lastIndex = 0

  // 逐个替换方法调用
  return expression.replace(
    /([\w.]+)\.(includes|indexOf|toString|startsWith|endsWith)\s*\(([^)]*)\)/g,
    (match, obj, method, args) => {
      if (method === 'toString' && !args.trim()) {
        return `wxsH.toString(${obj})`
      }
      return `wxsH.${method}(${obj}, ${args})`
    }
  )
}
