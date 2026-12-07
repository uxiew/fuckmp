import { readFile } from 'node:fs/promises'
import type { Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { readStaticScriptValue, type StaticValue } from '@/parser/script-static-value.js'
import { parseScript, traverseAST } from '@/utils/index.js'

export async function readSerializableExports(source: string): Promise<Set<string>> {
  const exports = new Set<string>()
  const ast = parseScript(await readFile(source, 'utf8'))
  traverseAST(ast, {
    Program(program) {
      for (const statement of program.node.body) {
        if (t.isExportDefaultDeclaration(statement)) {
          if (serializable(statement.declaration, program.scope)) exports.add('default')
        } else if (t.isExportNamedDeclaration(statement) && !statement.source && statement.exportKind !== 'type') {
          if (t.isVariableDeclaration(statement.declaration, { kind: 'const' })) {
            for (const { id } of statement.declaration.declarations) {
              if (t.isIdentifier(id) && serializable(id, program.scope)) exports.add(id.name)
            }
          }
          for (const specifier of statement.specifiers) {
            if (t.isExportSpecifier(specifier) && serializable(specifier.local, program.scope)) {
              exports.add(t.isIdentifier(specifier.exported) ? specifier.exported.name : specifier.exported.value)
            }
          }
        }
      }
      program.stop()
    }
  })
  return exports
}

function serializable(node: t.Node, scope: Scope): boolean {
  if (!t.isIdentifier(node)) return readStaticScriptValue(node, true) !== undefined
  const binding = scope.getBinding(node.name)
  if (!binding?.constant || binding.kind !== 'const' || !binding.path.isVariableDeclarator()) return false
  const value = readStaticScriptValue(binding.path.node.init, true)
  if (value === undefined) return false
  if (value === null || typeof value !== 'object') return true
  return binding.referencePaths.every(path =>
    path.isExportNamedDeclaration() || path.parentPath?.isExportDefaultDeclaration() || path.parentPath?.isExportSpecifier())
}

export function isSerializableJson(value: unknown): value is StaticValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isSerializableJson)
  return value !== null && typeof value === 'object' && Object.entries(value)
    .every(([key, entry]) => key !== '__proto__' && isSerializableJson(entry))
}
