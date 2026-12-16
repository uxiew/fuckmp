import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { unwrapSetupLiteral } from './script-static-value.js'

export const nativePropsKeysBinding = '__fmpDeclaredProps'

export function staticPropsMemberKey(node: t.MemberExpression | t.OptionalMemberExpression): string | undefined {
  if (!node.computed && t.isIdentifier(node.property)) return node.property.name
  if (node.computed && (t.isStringLiteral(node.property) || t.isNumericLiteral(node.property))) {
    return String(node.property.value)
  }
  return undefined
}

export function isStaticPropsMemberObject(path: NodePath): boolean {
  const node = path.node
  let parent = path.parentPath
  while (parent && unwrapSetupLiteral(parent.node) === node) {
    path = parent
    parent = path.parentPath
  }
  return Boolean((parent?.isMemberExpression() || parent?.isOptionalMemberExpression()) &&
    parent.node.object === path.node && staticPropsMemberKey(parent.node) !== undefined)
}

export function isNativeProps(node: t.Node | null | undefined): boolean {
  return t.isMemberExpression(node) && !node.computed &&
    t.isThisExpression(node.object) && t.isIdentifier(node.property, { name: 'properties' })
}

export function isProjectedProps(node: t.Node | null | undefined): boolean {
  return t.isCallExpression(node) && t.isMemberExpression(node.callee) && !node.callee.computed &&
    t.isIdentifier(node.callee.object, { name: '__fmpComposition' }) &&
    t.isIdentifier(node.callee.property, { name: 'projectProps' }) &&
    t.isIdentifier(node.arguments[1], { name: nativePropsKeysBinding })
}

export function projectNativeProps(): t.CallExpression {
  return t.callExpression(t.memberExpression(t.identifier('__fmpComposition'), t.identifier('projectProps')), [
    t.thisExpression(), t.identifier(nativePropsKeysBinding)
  ])
}
