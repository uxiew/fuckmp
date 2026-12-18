import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { unwrapSetupLiteral } from './script-static-value.js'
import { isNativeProps, isProjectedProps } from './script-native-props.js'

type WatchGetter = t.ArrowFunctionExpression | t.FunctionExpression

export function projectWatchProps(getter: WatchGetter) {
  const statement = t.expressionStatement(t.cloneNode(getter, true))
  let parameter!: t.Identifier
  traverseAST(t.file(t.program([statement])), {
    Program(path) { parameter = path.scope.generateUidIdentifier('watchProps') },
    MemberExpression(path) {
      if (isNativeProps(path.node)) path.replaceWith(t.cloneNode(parameter))
    },
    CallExpression(path) {
      if (isProjectedProps(path.node)) path.replaceWith(t.cloneNode(parameter))
    }
  })
  return { getter: statement.expression as WatchGetter, parameter: parameter.name }
}

export function directWatchProp(getter: WatchGetter): string | undefined {
  const { body } = getter
  const result = unwrapSetupLiteral(t.isBlockStatement(body) && body.body.length === 1 &&
    t.isReturnStatement(body.body[0]) ? body.body[0].argument : body)
  if (!t.isMemberExpression(result) || !isNativeProps(result.object)) return
  if (!result.computed && t.isIdentifier(result.property)) return result.property.name
  if (result.computed && t.isStringLiteral(result.property)) return result.property.value
  return undefined
}

function unwrap(path: NodePath): NodePath {
  const expression = unwrapSetupLiteral(path.node)
  while (path.node !== expression) path = path.get('expression') as NodePath
  return path
}

function isExistingReference(path: NodePath, getter: NodePath): boolean {
  path = unwrap(path)
  if (path.isThisExpression() || isProjectedProps(path.node)) return true
  if (path.isIdentifier()) {
    const binding = path.scope.getBinding(path.node.name)
    if (binding?.constant && binding.path.isVariableDeclarator() &&
      binding.scope.path === getter && binding.path.node.init &&
      (t.isMemberExpression(binding.path.node.init) || t.isOptionalMemberExpression(binding.path.node.init))) {
      const object = binding.path.get('init').get('object') as NodePath
      if (object.isIdentifier() && object.scope.getBinding(object.node.name)?.scope.path === getter) return false
      return isExistingReference(object, getter)
    }
    return !binding || (binding.scope.path !== getter && !binding.scope.path.findParent(parent => parent === getter))
  }
  if (path.isMemberExpression() || path.isOptionalMemberExpression()) {
    return isExistingReference(path.get('object') as NodePath, getter)
  }
  if (path.isConditionalExpression()) {
    return isExistingReference(path.get('consequent'), getter) && isExistingReference(path.get('alternate'), getter)
  }
  if (path.isLogicalExpression() && (path.node.operator === '||' || path.node.operator === '??') && path.get('right').isNullLiteral()) {
    return isExistingReference(path.get('left'), getter)
  }
  return false
}

function resultDepth(path: NodePath): number {
  path = unwrap(path)
  if (path.isArrayExpression()) return 1 + Math.max(0, ...path.get('elements').map(item => item.node ? resultDepth(item as NodePath) : 0))
  if (path.isObjectExpression()) return 1 + Math.max(0, ...path.get('properties').map(prop =>
    prop.isObjectProperty() ? resultDepth(prop.get('value') as NodePath) : 0))
  if (path.isCallExpression()) {
    const callee = path.get('callee')
    const [callback] = path.get('arguments')
    if (callee.isMemberExpression() && !callee.node.computed) {
      const method = callee.get('property')
      if (method.isIdentifier({ name: 'filter' }) || method.isIdentifier({ name: 'slice' })) {
        return Math.max(1, resultDepth(callee.get('object')))
      }
      if (method.isIdentifier({ name: 'map' }) && callback &&
          (callback.isArrowFunctionExpression() || callback.isFunctionExpression())) return 1 + getterDepth(callback)
    }
  }
  if (path.isConditionalExpression()) return Math.max(resultDepth(path.get('consequent')), resultDepth(path.get('alternate')))
  return 0
}

function getterDepth(source: NodePath): number {
  const getter = unwrap(source)
  if (!getter.isArrowFunctionExpression() && !getter.isFunctionExpression()) return 0
  const body = getter.get('body') as NodePath
  if (!body.isBlockStatement()) return resultDepth(body)
  let depth = 0
  body.traverse({
    Function(path) { path.skip() },
    ReturnStatement(path) {
      if (path.node.argument) depth = Math.max(depth, resultDepth(path.get('argument') as NodePath))
    }
  })
  return depth
}

export function readWatchResultMode(source: NodePath): number | number[] {
  const depth = (getter: NodePath) => usesShallowWatchResult(getter) ? Math.max(1, getterDepth(getter)) : 0
  const path = unwrap(source)
  if (path.isArrayExpression()) return path.get('elements').map(element => element.node ? depth(element as NodePath) : 0)
  return depth(path)
}

export function usesShallowWatchResult(source: NodePath): boolean {
  const getter = unwrap(source)
  if (!getter.isArrowFunctionExpression() && !getter.isFunctionExpression()) return false
  const body = getter.get('body') as NodePath
  if (!body.isBlockStatement()) return !isExistingReference(body, getter)
  let shallow = false
  body.traverse({
    Function(path) { path.skip() },
    ReturnStatement(path) {
      const result = path.get('argument')
      shallow ||= !!result.node && !isExistingReference(result as NodePath, getter)
    }
  })
  return shallow
}
