import type { NodePath } from '@babel/traverse'
import { unwrapSetupLiteral } from './script-static-value.js'

function unwrap(path: NodePath): NodePath {
  const expression = unwrapSetupLiteral(path.node)
  while (path.node !== expression) path = path.get('expression') as NodePath
  return path
}

function isExistingReference(path: NodePath, getter: NodePath): boolean {
  path = unwrap(path)
  if (path.isThisExpression()) return true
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
