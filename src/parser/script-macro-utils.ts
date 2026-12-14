/**
 * Script 解析器宏信息提取工具。
 */

import type { ArrayPattern, CallExpression, Node, ObjectPattern } from '@babel/types'
import * as t from '@babel/types'
import type { ScriptCodegenVariables } from './script-codegen-utils.js'
import { getStaticPropertyKey, readStaticDefault, readStaticScriptValue, type StaticValue } from './script-static-value.js'

/**
 * 宏提取所需的最小解析上下文。
 */
export interface ScriptMacroParseContext {
  variables: ScriptCodegenVariables
}

/**
 * 提取 Vue 3.5 defineProps 响应式解构的默认值和别名。
 */
export function extractDefinePropsDestructureInfo(
  pattern: ObjectPattern,
  _result: ScriptMacroParseContext
): { defaults: Record<string, StaticValue>; aliases: Record<string, string> } {
  const defaults: Record<string, StaticValue> = {}
  const aliases: Record<string, string> = {}

  pattern.properties.forEach(property => {
    if (property.type !== 'ObjectProperty') return

    const propName = getObjectPropertyKey(property.key)
    const localName = getDestructureLocalName(property.value)
    if (!propName || !localName) return

    aliases[localName] = propName

    if (property.value.type === 'AssignmentPattern') {
      const value = readStaticScriptValue(property.value.right)
      if (value !== undefined) defaults[propName] = value
    }
  })

  return { defaults, aliases }
}

/**
 * 获取数组解构的第一个标识符，用于 defineModel tuple 返回值。
 */
export function getArrayPatternFirstIdentifier(pattern: ArrayPattern): string {
  const firstElement = pattern.elements?.[0]
  return firstElement?.type === 'Identifier' ? firstElement.name : ''
}

export const transformedModelBindings = new WeakMap<CallExpression, string>()

export function modelModifiersProperty(name: string): string {
  return name === 'modelValue' ? 'modelModifiers' : name + 'Modifiers'
}

/**
 * 提取 withDefaults(defineProps(), defaults) 中的默认值。
 */
export function extractWithDefaultsInfo(node: CallExpression, _result: ScriptMacroParseContext): { defaults: Record<string, StaticValue> } {
  const defaultsNode = node.arguments[1]
  return {
    defaults: extractDefaultsObject(defaultsNode)
  }
}

/**
 * 提取 defineModel 变量信息。
 */
export function extractDefineModelInfo(
  node: CallExpression,
  variableName: string,
  _result: ScriptMacroParseContext
): {
  property: string
  variable: string
  type: string
  hasDeclaredType?: true
  modelBooleanCast?: boolean
  default: StaticValue | undefined
  required: boolean
  transformedBinding?: string
} {
  const firstArg = node.arguments[0]
  const secondArg = node.arguments[1]
  const hasNamedModel = firstArg?.type === 'StringLiteral'
  const optionsNode = hasNamedModel ? secondArg : firstArg
  const options = t.isObjectExpression(optionsNode) ? optionsNode.properties : []
  const getOption = (name: string) => options.find(option =>
    !t.isSpreadElement(option) && getStaticPropertyKey(option) === name)
  const typeOption = getOption('type')
  const defaultOption = getOption('default')
  const requiredOption = getOption('required')
  const transformedBinding = transformedModelBindings.get(node)
  const modelDefault = readStaticDefault(t.isObjectProperty(defaultOption) ? defaultOption.value : defaultOption)
  const runtimeType = t.isObjectProperty(typeOption) ? typeOption.value : undefined
  const typeParam = t.isTSTypeParameterInstantiation(node.typeParameters) ? node.typeParameters.params[0] : undefined
  const typeOrder = t.isArrayExpression(runtimeType)
    ? runtimeType.elements.map(element => t.isIdentifier(element) ? element.name : undefined)
    : !typeOption && t.isTSUnionType(typeParam)
      ? typeParam.types.map(type => t.isTSBooleanKeyword(type) || t.isTSLiteralType(type) && t.isBooleanLiteral(type.literal)
        ? 'Boolean' : t.isTSStringKeyword(type) || t.isTSLiteralType(type) && t.isStringLiteral(type.literal) ? 'String' : undefined)
      : undefined
  const booleanIndex = typeOrder?.indexOf('Boolean') ?? -1
  const stringIndex = typeOrder?.indexOf('String') ?? -1

  return {
    property: hasNamedModel ? firstArg.value : 'modelValue',
    variable: variableName,
    type: booleanIndex >= 0 ? 'Boolean' : inferDefineModelType(node, runtimeType, modelDefault),
    ...(typeOrder && { modelBooleanCast: booleanIndex >= 0 && (stringIndex < 0 || booleanIndex < stringIndex) }),
    ...((node.typeParameters?.params.length || typeOption) && { hasDeclaredType: true as const }),
    default: modelDefault,
    required: t.isObjectProperty(requiredOption) && t.isBooleanLiteral(requiredOption.value, { value: true }),
    ...(transformedBinding && { transformedBinding })
  }
}

/**
 * 提取 Vue 3.5 useTemplateRef 的 ref key。
 */
export function extractUseTemplateRefInfo(
  node: CallExpression,
  variableName: string
): { variable: string; ref?: string } {
  const firstArg = node.arguments[0]
  return {
    variable: variableName,
    ...(node.arguments.length === 1 && t.isStringLiteral(firstArg) && firstArg.value && { ref: firstArg.value })
  }
}

/**
 * 获取对象属性 key。
 */
function getObjectPropertyKey(key: Node): string {
  if (key.type === 'Identifier') return key.name
  if (key.type === 'StringLiteral' || key.type === 'NumericLiteral') return String(key.value)
  return ''
}

/**
 * 获取 defineProps 解构后的局部变量名。
 */
function getDestructureLocalName(value: Node): string {
  if (value.type === 'Identifier') return value.name
  if (value.type === 'AssignmentPattern' && value.left.type === 'Identifier') return value.left.name
  return ''
}

/**
 * 提取 withDefaults 的对象字面量默认值。
 */
function extractDefaultsObject(node: t.Node | undefined): Record<string, StaticValue> {
  if (!t.isObjectExpression(node)) return {}
  const defaults: Record<string, StaticValue> = {}
  node.properties.forEach(property => {
    const key = t.isObjectProperty(property) ? getStaticPropertyKey(property) :
      t.isObjectMethod(property) && !property.computed && t.isIdentifier(property.key) ? property.key.name : undefined
    if (!key || key === '__proto__') return
    const value = readStaticDefault(t.isObjectProperty(property) ? property.value : property)
    if (value !== undefined) defaults[key] = value
  })

  return defaults
}

/**
 * 从 defineModel 泛型或默认值中推断小程序 property 类型。
 */
function inferDefineModelType(node: CallExpression, runtimeType: t.Node | undefined, value: unknown): string {
  if (t.isIdentifier(runtimeType) && ['String', 'Number', 'Boolean', 'Array', 'Object'].includes(runtimeType.name)) {
    return runtimeType.name
  }
  const typeParam = t.isTSTypeParameterInstantiation(node.typeParameters) ? node.typeParameters.params[0] : undefined
  switch (typeParam?.type) {
    case 'TSNumberKeyword':
      return 'Number'
    case 'TSBooleanKeyword':
      return 'Boolean'
    case 'TSArrayType':
    case 'TSTupleType':
      return 'Array'
    case 'TSTypeLiteral':
      return 'Object'
    case 'TSTypeReference':
      return t.isIdentifier(typeParam.typeName) && ['Array', 'ReadonlyArray'].includes(typeParam.typeName.name)
        ? 'Array'
        : 'Object'
    case 'TSStringKeyword':
      return 'String'
  }
  if (Array.isArray(value)) return 'Array'
  if (typeof value === 'number') return 'Number'
  if (typeof value === 'boolean') return 'Boolean'
  if (value && typeof value === 'object') return 'Object'
  return 'String'
}
