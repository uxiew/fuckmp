/**
 * 跨文件本地 composable 模块解析工具。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import * as t from '@babel/types'
import { parseScript } from '@/utils/index.js'

export interface ResolvedExternalComposable {
  fnNode: t.FunctionDeclaration
  vueAliases: Map<string, string>
  sourceFile: string
}

/**
 * 解析相对路径的本地 composable 模块文件路径。
 */
export function resolveLocalComposableFile(importerFilename: string, source: string): string | null {
  if (!source.startsWith('.')) return null
  const basePath = resolve(dirname(importerFilename), source)
  const ext = extname(basePath)
  const candidates = ext
    ? [
        basePath,
        ...(ext === '.js' ? [basePath.replace(/\.js$/, '.ts')] : []),
        ...(ext === '.mjs' ? [basePath.replace(/\.mjs$/, '.mts')] : [])
      ]
    : [
        `${basePath}.ts`,
        `${basePath}.js`,
        `${basePath}.mts`,
        `${basePath}.mjs`,
        resolve(basePath, 'index.ts'),
        resolve(basePath, 'index.js')
      ]

  return candidates.find(candidate => existsSync(candidate)) ?? null
}

/**
 * 从本地模块加载指定导出名（或 default）的 composable 函数声明。
 */
export function loadExternalComposable(
  importerFilename: string,
  source: string,
  exportName: string | 'default'
): ResolvedExternalComposable | null {
  const sourceFile = resolveLocalComposableFile(importerFilename, source)
  if (!sourceFile) return null

  const ast = parseScript(readFileSync(sourceFile, 'utf8'))
  const vueAliases = collectVueImportAliases(ast)
  const localFunctions = new Map<string, t.FunctionDeclaration>()

  for (const stmt of ast.program.body) {
    if (t.isFunctionDeclaration(stmt) && stmt.id) {
      localFunctions.set(stmt.id.name, stmt)
    } else if (t.isVariableDeclaration(stmt, { kind: 'const' })) {
      for (const decl of stmt.declarations) {
        if (t.isIdentifier(decl.id) && decl.init) {
          const converted = toFunctionDeclaration(decl.id.name, decl.init)
          if (converted) localFunctions.set(decl.id.name, converted)
        }
      }
    }
  }

  for (const stmt of ast.program.body) {
    if (exportName === 'default' && t.isExportDefaultDeclaration(stmt)) {
      const decl = stmt.declaration
      if (t.isFunctionDeclaration(decl)) {
        const named = decl.id
          ? decl
          : t.functionDeclaration(t.identifier('__defaultComposable'), decl.params, decl.body, decl.generator, decl.async)
        return { fnNode: named, vueAliases, sourceFile }
      }
      if (t.isIdentifier(decl) && localFunctions.has(decl.name)) {
        return { fnNode: localFunctions.get(decl.name)!, vueAliases, sourceFile }
      }
      const converted = toFunctionDeclaration('__defaultComposable', decl)
      if (converted) return { fnNode: converted, vueAliases, sourceFile }
    }

    if (exportName !== 'default' && t.isExportNamedDeclaration(stmt)) {
      if (stmt.declaration) {
        if (t.isFunctionDeclaration(stmt.declaration) && stmt.declaration.id?.name === exportName) {
          return { fnNode: stmt.declaration, vueAliases, sourceFile }
        }
        if (t.isVariableDeclaration(stmt.declaration, { kind: 'const' })) {
          for (const decl of stmt.declaration.declarations) {
            if (t.isIdentifier(decl.id, { name: exportName }) && decl.init) {
              const converted = toFunctionDeclaration(exportName, decl.init)
              if (converted) return { fnNode: converted, vueAliases, sourceFile }
            }
          }
        }
      }
      for (const spec of stmt.specifiers) {
        if (t.isExportSpecifier(spec)) {
          const exported = t.isIdentifier(spec.exported) ? spec.exported.name : spec.exported.value
          if (exported === exportName && localFunctions.has(spec.local.name)) {
            return { fnNode: localFunctions.get(spec.local.name)!, vueAliases, sourceFile }
          }
        }
      }
    }
  }

  return null
}

/**
 * 将箭头函数或函数表达式转为等价的 FunctionDeclaration 以便统一静态展开。
 */
export function toFunctionDeclaration(name: string, node: t.Node): t.FunctionDeclaration | null {
  if (t.isArrowFunctionExpression(node)) {
    const body = t.isBlockStatement(node.body)
      ? node.body
      : t.blockStatement([t.returnStatement(node.body)])
    return t.functionDeclaration(t.identifier(name), node.params, body, false, node.async)
  }
  if (t.isFunctionExpression(node)) {
    return t.functionDeclaration(t.identifier(name), node.params, node.body, node.generator, node.async)
  }
  return null
}

function collectVueImportAliases(ast: t.File): Map<string, string> {
  const aliases = new Map<string, string>()
  for (const stmt of ast.program.body) {
    if (!t.isImportDeclaration(stmt) || stmt.source.value !== 'vue' || stmt.importKind === 'type') continue
    for (const spec of stmt.specifiers) {
      if (t.isImportSpecifier(spec) && spec.importKind !== 'type') {
        const imported = t.isIdentifier(spec.imported) ? spec.imported.name : spec.imported.value
        aliases.set(spec.local.name, imported)
      }
    }
  }
  return aliases
}
