import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { parseScript, projectRelativePath, traverseAST } from '@/utils/index.js'
import { resolveLocalComposableFile } from './script-composable-resolver.js'
import { readStaticScriptValue, unwrapSetupLiteral } from './script-static-value.js'

function encodeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9]/gu, char => `_${char.codePointAt(0)!.toString(16)}_`)
}

function isSymbolDeclaration(node: t.Node | null | undefined): boolean {
  if (t.isTSAsExpression(node) || t.isTSSatisfiesExpression(node) || t.isTSTypeAssertion(node)) {
    return isSymbolDeclaration(node.expression)
  }
  return t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'Symbol' })
}

export function resolveInjectionKey(node: t.Node | undefined, scope: Scope, filename: string, inputRoot: string):
  { key: string; packetKey: string } | null {
  const value = readInjectionLiteral(node)
  if (typeof value === 'string') return { key: value, packetKey: 'k_' + encodeKey(value) }
  if (!t.isIdentifier(node)) return null
  const binding = scope.getBinding(node.name)
  // @babel/traverse 7.29+ 将 ESM import 实时绑定（kind === 'module'）的 constant 置为 false，导出端常量性由下方目标模块 AST 校验保证
  if (!binding || (!binding.constant && !(binding.kind === 'module' && binding.constantViolations.length === 0))) return null
  const path = binding.path
  if (path.isVariableDeclarator() && binding.kind === 'const') {
    const literal = readInjectionLiteral(path.node.init)
    if (typeof literal === 'string') return { key: literal, packetKey: 'k_' + encodeKey(literal) }
  }
  if (path.isVariableDeclarator() && binding.kind === 'const' &&
    !path.scope.getBinding('Symbol') && isSymbolDeclaration(path.node.init)) {
    const key = projectRelativePath(inputRoot, filename) + '#' + node.name
    return { key, packetKey: 's_' + encodeKey(key) }
  }
  if ((!path.isImportSpecifier() && !path.isImportDefaultSpecifier()) || !path.parentPath.isImportDeclaration()) return null
  const name = path.isImportDefaultSpecifier() ? 'default' :
    t.isIdentifier(path.node.imported) ? path.node.imported.name : path.node.imported.value
  try {
    const source = path.parentPath.node.source.value
    const resolved = /^[@~]\//.test(source)
      ? resolveLocalComposableFile(resolve(inputRoot, 'index.vue'), './' + source.slice(2))
      : resolveLocalComposableFile(filename, source)
    if (!resolved) return null
    const target = realpathSync(resolved)
    const module = parseScript(readFileSync(target, 'utf8'))
    const symbols = new Set<string>()
    traverseAST(module, {
      Program(program) {
        if (!program.scope.getBinding('Symbol')) {
          for (const binding of Object.values(program.scope.bindings)) {
            if (binding.kind === 'const' && binding.constant && binding.path.isVariableDeclarator() &&
              isSymbolDeclaration(binding.path.node.init)) symbols.add(binding.identifier.name)
          }
        }
        program.skip()
      }
    })
    const exports = new Map<string, string>()
    for (const statement of module.program.body) {
      if (t.isExportNamedDeclaration(statement) && !statement.source) {
        for (const spec of statement.specifiers) {
          if (t.isExportSpecifier(spec)) {
            exports.set(t.isIdentifier(spec.exported) ? spec.exported.name : spec.exported.value, spec.local.name)
          }
        }
      } else if (t.isExportDefaultDeclaration(statement) && t.isIdentifier(statement.declaration)) {
        exports.set('default', statement.declaration.name)
      }
      const declaration = t.isExportNamedDeclaration(statement) ? statement.declaration : statement
      if (!t.isVariableDeclaration(declaration, { kind: 'const' })) continue
      for (const { id } of declaration.declarations) {
        if (t.isIdentifier(id) && t.isExportNamedDeclaration(statement)) exports.set(id.name, id.name)
      }
    }
    const local = exports.get(name)
    if (!local || !symbols.has(local)) return null
    const key = projectRelativePath(inputRoot, target) + '#' + local
    return { key, packetKey: 's_' + encodeKey(key) }
  } catch {
    return null
  }
}

export function readInjectionLiteral(node: t.Node | null | undefined) {
  const value = unwrapSetupLiteral(node)
  return t.isTemplateLiteral(value) && value.expressions.length === 0
    ? value.quasis[0]?.value.cooked ?? undefined
    : readStaticScriptValue(value)
}
