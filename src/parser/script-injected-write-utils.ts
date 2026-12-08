import type { Binding, NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { unwrapSetupLiteral } from './script-static-value.js'

type WriteTarget = { node: t.Node; scope: Scope; depth: number }
const arrayMutators = new Set(['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift'])
export const loweredSetupCalls = new WeakMap<t.CallExpression | t.OptionalCallExpression, string>()

export function injectedAssignmentTarget(path: NodePath): t.Node | undefined {
  return path.isAssignmentExpression() ? path.node.left :
    path.isUpdateExpression() || path.isUnaryExpression({ operator: 'delete' }) ? path.node.argument : undefined
}

function readonlyCondition(node: t.Node, scope: Scope, binding: Binding, whenTrue: boolean): boolean {
  const test = unwrapSetupLiteral(node)
  if (t.isUnaryExpression(test, { operator: '!' })) return readonlyCondition(test.argument, scope, binding, !whenTrue)
  if (t.isLogicalExpression(test) && test.operator === (whenTrue ? '&&' : '||')) {
    return readonlyCondition(test.left, scope, binding, whenTrue) || readonlyCondition(test.right, scope, binding, whenTrue)
  }
  if (whenTrue || !t.isCallExpression(test) || test.arguments.length !== 1) return false
  const [arg] = test.arguments
  return t.isIdentifier(arg) && scope.getBinding(arg.name) === binding &&
    t.isMemberExpression(test.callee) && !test.callee.loc && !test.callee.computed &&
    t.isIdentifier(test.callee.object, { name: '__fmpComposition' }) &&
    t.isIdentifier(test.callee.property, { name: 'isReadonly' })
}

export function isGuardedInjectWrite(path: NodePath, binding: Binding): boolean {
  for (let child = path, parent = child.parentPath; parent && !parent.isFunction(); child = parent, parent = parent.parentPath) {
    if (parent.isIfStatement() || parent.isConditionalExpression()) {
      if ((child.key === 'consequent' || child.key === 'alternate') &&
        readonlyCondition(parent.node.test, parent.scope, binding, child.key === 'consequent')) return true
    } else if (parent.isLogicalExpression() && child.key === 'right' && parent.node.operator !== '??' &&
      readonlyCondition(parent.node.left, parent.scope, binding, parent.node.operator === '&&')) return true
    else if (parent.isBlockStatement() && child.listKey === 'body' && typeof child.key === 'number') {
      const preceding = parent.node.body.slice(0, child.key)
      if (preceding.some(stmt => t.isIfStatement(stmt) &&
        (t.isReturnStatement(stmt.consequent) || t.isBlockStatement(stmt.consequent) &&
          stmt.consequent.body.length === 1 && t.isReturnStatement(stmt.consequent.body[0])) &&
        readonlyCondition(stmt.test, parent.scope, binding, false))) return true
    }
  }
  return false
}

export function injectedCallWriteTargets(path: NodePath<t.CallExpression>, seen = new Set<t.Node>()): WriteTarget[] {
  const { callee, arguments: args } = path.node
  const local = t.isIdentifier(callee) ? callee.name : loweredSetupCalls.get(path.node)
  if (local === undefined && t.isMemberExpression(callee)) {
    const key = callee.computed ? t.isStringLiteral(callee.property) && callee.property.value :
      t.isIdentifier(callee.property) && callee.property.name
    if (key === 'assign' && t.isIdentifier(callee.object, { name: 'Object' }) && !path.scope.getBinding('Object')) {
      return t.isExpression(args[0]) && args.length > 1 ? [{ node: args[0], scope: path.scope, depth: 1 }] : []
    }
    return key && arrayMutators.has(key) ? [{ node: callee.object, scope: path.scope, depth: 1 }] : []
  }
  if (local === undefined) return []
  const binding = path.scope.getBinding(local)
  if (!binding?.constant || seen.has(binding.path.node)) return []
  const fn = binding.path.isVariableDeclarator() ? binding.path.get('init') : binding.path
  if (!fn.isFunctionDeclaration() && !fn.isFunctionExpression() && !fn.isArrowFunctionExpression()) return []
  if (fn.node.async || fn.node.generator || args.some(arg => t.isSpreadElement(arg))) return []
  const next = new Set(seen).add(binding.path.node)
  const parameters = new Map<Binding, t.Expression>()
  fn.node.params.forEach((param, index) => {
    const arg = args[index]
    const parameter = t.isIdentifier(param) ? fn.scope.getBinding(param.name) : undefined
    if (parameter?.constant && t.isExpression(arg)) parameters.set(parameter, arg)
  })
  if (!parameters.size) return []
  const targets: WriteTarget[] = []
  function record(node: t.Node | undefined, scope: Scope, depth = 0, aliases = new Set<Binding>()) {
    const value = unwrapSetupLiteral(node)
    if (t.isMemberExpression(value)) {
      record(value.object, scope, depth + 1, aliases)
    } else if (depth > 0 && t.isIdentifier(value)) {
      const root = scope.getBinding(value.name)
      if (!root || aliases.has(root)) return
      const arg = parameters.get(root)
      if (arg) targets.push({ node: arg, scope: path.scope, depth })
      else if (root.kind === 'const' && root.constant && root.path.isVariableDeclarator()) {
        record(root.path.node.init ?? undefined, root.path.scope, depth, aliases.add(root))
      }
    }
  }
  fn.traverse({
    Function(inner) { inner.skip() },
    'AssignmentExpression|UpdateExpression|UnaryExpression'(inner) {
      record(injectedAssignmentTarget(inner), inner.scope)
    },
    CallExpression(inner) {
      for (const target of injectedCallWriteTargets(inner, next)) record(target.node, target.scope, target.depth)
    }
  })
  return targets
}
