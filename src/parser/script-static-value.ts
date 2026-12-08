import * as t from '@babel/types'

import type { SetupStaticValue } from '@/types/compiler.js'

export type StaticValue = SetupStaticValue

export function unwrapSetupLiteral(node: t.Node | null | undefined) {
  while (t.isTSAsExpression(node) || t.isTSSatisfiesExpression(node) || t.isTSTypeAssertion(node) ||
    t.isTSNonNullExpression(node) || t.isParenthesizedExpression(node)) node = node.expression
  return node
}

export function isSetupContainerLiteral(node: t.Node | null | undefined): boolean {
  const value = unwrapSetupLiteral(node)
  return t.isObjectExpression(value) || t.isArrayExpression(value)
}

export function needsExecutableSetupLiteral(node: t.Expression): boolean {
  const value = unwrapSetupLiteral(node)
  if (t.isObjectExpression(value)) return true
  if (!t.isArrayExpression(value)) return false
  let callable = false
  t.traverseFast(value, child => { if (t.isFunction(child)) callable = true })
  return callable
}

export function readStaticScriptValue(node: t.Node | null | undefined, expressions = false): StaticValue | undefined {
  if (t.isNullLiteral(node)) return null
  if (t.isStringLiteral(node) || t.isBooleanLiteral(node)) return node.value
  if (t.isNumericLiteral(node)) return Number.isFinite(node.value) ? node.value : undefined

  if (t.isTSAsExpression(node) || t.isTSSatisfiesExpression(node) || t.isTSTypeAssertion(node) ||
    t.isParenthesizedExpression(node)) {
    return readStaticScriptValue(node.expression, expressions)
  }

  if (t.isUnaryExpression(node) && (node.operator === '-' || node.operator === '+')) {
    const value = readStaticScriptValue(node.argument, expressions)
    if (typeof value === 'number') return node.operator === '-' ? -value : value
  }

  if (expressions && t.isTemplateLiteral(node) && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined
  }

  if (expressions && t.isBinaryExpression(node)) {
    const left = readStaticScriptValue(node.left, expressions)
    const right = readStaticScriptValue(node.right, expressions)
    if (node.operator === '+' && (typeof left === 'string' || typeof right === 'string') &&
        (typeof left === 'number' || typeof left === 'string') && (typeof right === 'number' || typeof right === 'string')) {
      return String(left) + String(right)
    }
    if (typeof left !== 'number' || typeof right !== 'number') return undefined
    const result = node.operator === '+' ? left + right : node.operator === '-' ? left - right :
      node.operator === '*' ? left * right : node.operator === '/' ? left / right :
      node.operator === '%' ? left % right : node.operator === '**' ? left ** right : undefined
    return Number.isFinite(result) ? result : undefined
  }

  if (t.isArrayExpression(node)) {
    const values = node.elements.map(element => readStaticScriptValue(element, expressions))
    if (values.every(value => value !== undefined)) return values
  }

  if (t.isObjectExpression(node)) {
    const entries: Array<[string, StaticValue]> = []
    for (const property of node.properties) {
      if (!t.isObjectProperty(property)) return undefined
      const key = getStaticPropertyKey(property)
      const value = readStaticScriptValue(property.value, expressions)
      if (key === undefined || key === '__proto__' || value === undefined) return undefined
      entries.push([key, value])
    }
    return Object.fromEntries(entries)
  }

  return undefined
}

export function getStaticPropertyKey(node: t.ObjectProperty | t.ObjectMethod): string | undefined {
  const { key, computed } = node
  if (t.isStringLiteral(key) || t.isNumericLiteral(key)) return String(key.value)
  if (!computed && t.isIdentifier(key)) return key.name
  return undefined
}

export function readStaticDefault(node: t.Node | null | undefined): StaticValue | undefined {
  if (t.isArrowFunctionExpression(node) || t.isFunctionExpression(node) || t.isObjectMethod(node)) {
    if (node.params.length || node.async || node.generator) return undefined
    if (!t.isBlockStatement(node.body)) return readStaticScriptValue(node.body)
    const statement = node.body.body[0]
    return node.body.body.length === 1 && t.isReturnStatement(statement)
      ? readStaticScriptValue(statement.argument)
      : undefined
  }
  return readStaticScriptValue(node)
}
