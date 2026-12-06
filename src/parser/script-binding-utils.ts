import type { NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { VUE3_MACROS } from '@/types/index.js'

const vueNames = new Set<string>(Object.values(VUE3_MACROS))
export const loweredComposableApis = new WeakMap<t.CallExpression, string>()

export function getVueCallName(call: t.CallExpression, scope: Scope): string | null {
  const lowered = loweredComposableApis.get(call)
  if (lowered) return lowered
  const callee = call.callee
  if (!t.isIdentifier(callee)) return null

  const binding = scope.getBinding(callee.name)
  if (!binding) return vueNames.has(callee.name) ? callee.name : null

  const name = getVueImportName(binding.path)
  return name !== null && vueNames.has(name) ? name : null
}

export function getVueImportName(specifier: NodePath | undefined): string | null {
  const declaration = specifier?.parentPath
  if (!declaration?.isImportDeclaration() ||
    declaration.node.source.value !== 'vue' || declaration.node.importKind === 'type' ||
    !specifier) {
    return null
  }
  if (specifier.isImportNamespaceSpecifier() || specifier.isImportDefaultSpecifier()) return '*'
  if (!specifier.isImportSpecifier() || specifier.node.importKind === 'type') return null
  const { imported } = specifier.node
  return t.isIdentifier(imported) ? imported.name : imported.value
}

export function isSetupDeclaration(path: NodePath): boolean {
  const parent = path.parentPath
  return Boolean(parent?.isProgram() ||
    ((parent?.isExportNamedDeclaration() || parent?.isExportDefaultDeclaration()) && parent.parentPath?.isProgram()))
}

export function isSetupCall(path: NodePath<t.CallExpression>): boolean {
  const parent = path.parentPath
  if (parent?.isExpressionStatement()) return parent.parentPath?.isProgram() === true
  if (parent?.isVariableDeclarator() && parent.node.init === path.node && parent.parentPath) {
    return isSetupDeclaration(parent.parentPath)
  }
  return parent?.isCallExpression() && parent.node.arguments[0] === path.node &&
    getVueCallName(parent.node, parent.scope) === 'withDefaults' &&
    isSetupCall(parent)
}

export function isInjectRefDefault(path: NodePath<t.CallExpression>): boolean {
  const name = getVueCallName(path.node, path.scope)
  if (name !== 'ref' && name !== 'shallowRef') return false
  const parent = path.parentPath
  return parent.isCallExpression() && parent.node.arguments[1] === path.node &&
    getVueCallName(parent.node, parent.scope) === 'inject' && parent.parentPath.isVariableDeclarator() &&
    t.isIdentifier(parent.parentPath.node.id) && isSetupDeclaration(parent.parentPath.parentPath)
}

export function getSetupFunctionPath(name: string, scope: Scope) {
  const binding = scope.getBinding(name)
  if (!binding?.constant) return
  const path = binding.path
  if (path.isFunctionDeclaration() && isSetupDeclaration(path)) return path
  if (path.isVariableDeclarator() && isSetupDeclaration(path.parentPath)) {
    const fn = path.get('init')
    if (fn.isFunctionExpression() || fn.isArrowFunctionExpression()) return fn
  }
  return undefined
}
