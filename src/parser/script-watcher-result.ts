import type { NodePath } from '@babel/traverse'
import { unwrapSetupLiteral } from './script-static-value.js'

function unwrap(path: NodePath): NodePath {
  const expression = unwrapSetupLiteral(path.node)
  while (path.node !== expression) path = path.get('expression') as NodePath
  return path
}

function isFreshContainer(path: NodePath): boolean {
  path = unwrap(path)
  if (path.isObjectExpression() || path.isArrayExpression()) return true
  if (path.isConditionalExpression()) {
    return isFreshContainer(path.get('consequent')) && isFreshContainer(path.get('alternate'))
  }
  if (!path.isCallExpression()) return false
  const callee = path.get('callee')
  if (!callee.isMemberExpression() || callee.node.computed ||
    !callee.get('object').isIdentifier({ name: 'Object' }) || callee.scope.getBinding('Object')) return false
  const method = callee.get('property')
  if (method.isIdentifier({ name: 'values' }) || method.isIdentifier({ name: 'keys' }) ||
    method.isIdentifier({ name: 'entries' })) return true
  if (!method.isIdentifier({ name: 'assign' }) && !method.isIdentifier({ name: 'defineProperty' }) &&
    !method.isIdentifier({ name: 'defineProperties' })) return false
  const [target] = path.get('arguments')
  return !!target && isFreshContainer(target)
}

export function isFreshWatchGetter(source: NodePath): boolean {
  const getter = unwrap(source)
  if (!getter.isArrowFunctionExpression() && !getter.isFunctionExpression()) return false
  const body = getter.get('body') as NodePath
  if (!body.isBlockStatement()) return isFreshContainer(body)
  let hasReturn = false
  let returnsFresh = true
  body.traverse({
    Function(path) { path.skip() },
    ReturnStatement(path) {
      hasReturn = true
      const result = path.get('argument')
      returnsFresh &&= !!result.node && isFreshContainer(result as NodePath)
    }
  })
  return hasReturn && returnsFresh
}
