/**
 * Vue 模板 `v-for` 节点渲染与数值范围迭代源静态判定工具。
 *
 * Vue 3 的 `v-for="n in count"` 在 `count` 为数值时迭代 `1..count`（1-based），
 * 而微信小程序原生 `wx:for="{{count}}"` 对数字迭代 `0..count-1`（0-based）。
 * 通过编译期类型与响应式初始值静态分析，将确定为数值的迭代表达式统一降级为 `wxsH.range(...)`。
 */

import { parseExpression } from '@babel/parser'
import type { Node } from '@babel/types'
import { getSimpleVueExpression, type VueTemplateFor, type VueTemplateNode } from '@/parser/vue-template-ast.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/index.js'
import type { TransformContext, TransformProp } from '@/types/index.js'
import type { UiSelection } from './ui/group-selection.js'
import { extractWxmlTemplateExpression, resolveVueTemplateForKeyExpression } from './vue-template-node-utils.js'
import { readLoopPattern } from './vue-template-static-lowering.js'

const ALWAYS_NUMERIC_BINARY_OPS = new Set([
  '-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>'
])

const NUMERIC_MATH_METHODS = new Set([
  'abs', 'acos', 'acosh', 'asin', 'asinh', 'atan', 'atan2', 'atanh',
  'cbrt', 'ceil', 'clz32', 'cos', 'cosh', 'exp', 'expm1', 'floor',
  'fround', 'hypot', 'imul', 'log', 'log10', 'log1p', 'log2',
  'max', 'min', 'pow', 'random', 'round', 'sign', 'sin', 'sinh',
  'sqrt', 'tan', 'tanh', 'trunc'
])

export type VueForChildRenderer = (
  node: VueTemplateNode,
  selection?: UiSelection | null,
  itemClass?: string
) => string

/**
 * 提取 `v-for` 条目与索引别名。
 */
export function getForAliases(node: VueTemplateFor, item?: string): { item: string; index: string } {
  return {
    item: item ?? node.valueAlias?.loc?.source ?? getSimpleVueExpression(node.valueAlias) ?? 'item',
    index: node.keyAlias?.loc?.source ?? getSimpleVueExpression(node.keyAlias) ?? `__fmpIndex${node.loc?.start?.offset ?? 0}`
  }
}

/**
 * 转换 Vue template v-for AST 节点。
 */
export function transformVueTemplateForNode(
  node: VueTemplateFor,
  context: TransformContext,
  renderChild: VueForChildRenderer,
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
  if (
    node.objectIndexAlias ||
    source.trimStart().startsWith('{') ||
    (data !== null && typeof data === 'object' && !Array.isArray(data))
  ) {
    const line = node.loc?.start?.line
    recordUnsupportedTemplateFeatures(context, { capability: 'v-for object enumeration', ...(line !== undefined && { line }) })
    return ''
  }
  const numericRange = isNumericForSource(source, context)
  if (numericRange) context._needsWxsHelpers = true
  const iterable = numericRange ? `wxsH.range(${source})` : source
  const key = keyExpression ? ` wx:key="${keyExpression}"` : ''
  const forAttrs = `wx:for="{{${iterable.replace(/"/g, '&quot;')}}}" wx:for-item="${valueAlias}" wx:for-index="${keyAlias}"${key}`

  const children = node.children || []
  const [firstChild] = children
  if (children.length === 1 && firstChild?.type === 1) {
    const childWxml = renderChild(firstChild)
    const match = childWxml.match(/^(<[\w-]+)/)
    return match ? childWxml.replace(match[0], `${match[0]} ${forAttrs}`) : `<block ${forAttrs}>${childWxml}</block>`
  }

  const childrenWxml = children.map(child => renderChild(child)).join('')
  return `<block ${forAttrs}>${childrenWxml}</block>`
}

/**
 * 判断 WXML `v-for` 源表达式在当前 SFC 上下文中是否静态确定为数值类型。
 */
export function isNumericForSource(source: string, context: TransformContext): boolean {
  const trimmed = source.trim()
  if (!trimmed) return false
  if (/^\d+$/.test(trimmed)) return true

  try {
    const ast = parseExpression(trimmed)
    return isNumericAstNode(ast, context, new Set())
  } catch {
    return false
  }
}

function isNumericAstNode(
  node: Node,
  context: TransformContext,
  visitingComputed: Set<string>
): boolean {
  switch (node.type) {
    case 'NumericLiteral':
      return true

    case 'UnaryExpression':
      return node.operator === '+' || node.operator === '-' || node.operator === '~'

    case 'BinaryExpression':
      if (ALWAYS_NUMERIC_BINARY_OPS.has(node.operator)) return true
      if (node.operator === '+') {
        return (
          node.left.type !== 'PrivateName' &&
          isNumericAstNode(node.left, context, visitingComputed) &&
          isNumericAstNode(node.right, context, visitingComputed)
        )
      }
      return false

    case 'ConditionalExpression':
      return (
        isNumericAstNode(node.consequent, context, visitingComputed) &&
        isNumericAstNode(node.alternate, context, visitingComputed)
      )

    case 'LogicalExpression':
      return (
        isNumericAstNode(node.left, context, visitingComputed) &&
        isNumericAstNode(node.right, context, visitingComputed)
      )

    case 'Identifier':
      return isNumericIdentifier(node.name, context, visitingComputed)

    case 'MemberExpression':
      return isNumericMemberExpression(node.object, node.property, node.computed, context, visitingComputed)

    case 'CallExpression': {
      if (node.callee.type === 'Identifier') {
        return node.callee.name === 'Number' || node.callee.name === 'parseInt' || node.callee.name === 'parseFloat'
      }
      if (
        node.callee.type === 'MemberExpression' &&
        !node.callee.computed &&
        node.callee.object.type === 'Identifier' &&
        node.callee.property.type === 'Identifier'
      ) {
        if (node.callee.object.name === 'Math' && NUMERIC_MATH_METHODS.has(node.callee.property.name)) {
          return true
        }
        if (
          node.callee.object.name === 'Number' &&
          (node.callee.property.name === 'parseInt' || node.callee.property.name === 'parseFloat')
        ) {
          return true
        }
      }
      return false
    }

    default:
      return false
  }
}

function isNumericPropDefinition(prop: TransformProp | undefined): boolean {
  if (!prop) return false
  if (prop === Number) return true
  if (typeof prop === 'function') return false
  if (prop.type === Number || prop.type === 'Number' || prop.declaredModelType === Number) {
    return true
  }
  return prop.type === undefined && typeof prop.default === 'number'
}

function isNumericIdentifier(
  name: string,
  context: TransformContext,
  visitingComputed: Set<string>
): boolean {
  const mappedProp = context.propAliases?.get(name) ?? name
  if (isNumericPropDefinition(context.props[mappedProp])) return true

  const reactiveVar = context.reactiveVariables?.get(name)
  if (reactiveVar?.type === 'ref' && typeof reactiveVar.initialValue === 'number') {
    return true
  }

  if (typeof context.data?.[name] === 'number') {
    return true
  }

  const initializer = context.setupInitializers?.get(name)
  if (initializer?.kind === 'static' && typeof initializer.value === 'number') {
    return true
  }

  if (
    (reactiveVar?.type === 'computed' || Object.hasOwn(context.computed, name)) &&
    !visitingComputed.has(name)
  ) {
    const getterSource = context.computed[name]?.getter
    if (getterSource) {
      visitingComputed.add(name)
      try {
        return isNumericComputedGetter(getterSource, context, visitingComputed)
      } finally {
        visitingComputed.delete(name)
      }
    }
  }

  return false
}

function isNumericMemberExpression(
  object: Node,
  property: Node,
  computed: boolean,
  context: TransformContext,
  visitingComputed: Set<string>
): boolean {
  if (computed || property.type !== 'Identifier') return false
  const propName = property.name

  if (object.type === 'ThisExpression') {
    return isNumericIdentifier(propName, context, visitingComputed)
  }

  if (
    object.type === 'MemberExpression' &&
    !object.computed &&
    object.object.type === 'ThisExpression' &&
    object.property.type === 'Identifier'
  ) {
    const holder = object.property.name
    if (holder === 'data' || holder === 'properties') {
      return isNumericIdentifier(propName, context, visitingComputed)
    }
    if (propName === 'value') {
      return isNumericIdentifier(holder, context, visitingComputed)
    }
  }

  if (object.type !== 'Identifier') return false
  if (context.propNamespaces?.has(object.name)) {
    return isNumericPropDefinition(context.props[propName])
  }

  const reactiveVar = context.reactiveVariables?.get(object.name)
  if (
    reactiveVar?.type === 'reactive' &&
    reactiveVar.initialValue &&
    typeof reactiveVar.initialValue === 'object' &&
    !Array.isArray(reactiveVar.initialValue) &&
    typeof (reactiveVar.initialValue as Record<string, unknown>)[propName] === 'number'
  ) {
    return true
  }

  const dataRecord = context.data?.[object.name]
  if (
    dataRecord &&
    typeof dataRecord === 'object' &&
    !Array.isArray(dataRecord) &&
    typeof (dataRecord as Record<string, unknown>)[propName] === 'number'
  ) {
    return true
  }

  return false
}

function isNumericComputedGetter(
  getterSource: string,
  context: TransformContext,
  visitingComputed: Set<string>
): boolean {
  const trimmed = getterSource.trim()
  if (!trimmed) return false

  try {
    const parsed = parseExpression(trimmed)
    if (parsed.type === 'ArrowFunctionExpression' || parsed.type === 'FunctionExpression') {
      if (parsed.body.type !== 'BlockStatement') {
        return isNumericAstNode(parsed.body, context, visitingComputed)
      }
      const returns = parsed.body.body.filter(stmt => stmt.type === 'ReturnStatement')
      return (
        returns.length > 0 &&
        returns.every(stmt => Boolean(stmt.argument && isNumericAstNode(stmt.argument, context, visitingComputed)))
      )
    }
    return isNumericAstNode(parsed, context, visitingComputed)
  } catch {
    const singleReturn = /^return\s+([\s\S]+?);?$/.exec(trimmed)?.[1]
    if (!singleReturn) return false
    try {
      return isNumericAstNode(parseExpression(singleReturn), context, visitingComputed)
    } catch {
      return false
    }
  }
}
