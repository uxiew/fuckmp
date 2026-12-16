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
    return !binding || (binding.scope.path !== getter && !binding.scope.path.findParent(parent => parent === getter))
  }
  if (path.isMemberExpression() || path.isOptionalMemberExpression()) {
    return isExistingReference(path.get('object') as NodePath, getter)
  }
  if (path.isConditionalExpression()) {
    return isExistingReference(path.get('consequent'), getter) && isExistingReference(path.get('alternate'), getter)
  }
  return false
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
