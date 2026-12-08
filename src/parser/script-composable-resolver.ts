/**
 * 跨文件本地 composable 模块解析工具。
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import * as t from '@babel/types'
import { NATIVE_PAGE_LIFECYCLE_HOOKS } from '@/types/index.js'
import { parseScript, traverseAST } from '@/utils/index.js'
import { getVueCallName } from './script-binding-utils.js'
import { readStaticScriptValue, type StaticValue } from './script-static-value.js'
import { isSetupUtilityImport } from './script-setup-modules.js'

export const nativeComposablePageHooks = NATIVE_PAGE_LIFECYCLE_HOOKS
export const nativePageHookSources = new Set([
  '@dcloudio/uni-app',
  'vue',
  'fuckmp',
  'fuckmp/runtime'
])

export interface SharedComposableState {
  kind: 'ref' | 'reactive'
  value: StaticValue
  key: string
}

export interface ResolvedExternalComposable {
  fnNode: t.FunctionDeclaration
  vueAliases: Map<string, string>
  pageHookAliases: Map<string, string>
  sharedState: Map<string, SharedComposableState>
  moduleBindings: Set<string>
  sourceFile: string
  utilityImports: Map<string, { source: string; specifier: t.ImportDeclaration['specifiers'][number] }>
}

/**
 * 解析相对路径的本地 composable 模块文件路径。
 */
export function resolveLocalComposableFile(importerFilename: string, source: string, trackDependency?: (file: string, missing?: boolean) => void): string | null {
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

  const found = candidates.find(candidate => existsSync(candidate))
  if (found) trackDependency?.(found)
  else if (trackDependency) for (const candidate of candidates) trackDependency(candidate, true)
  return found ?? null
}

/**
 * 从本地模块加载指定导出名（或 default）的 composable 函数声明。
 */
export function loadExternalComposable(
  importerFilename: string,
  source: string,
  exportName: string | 'default',
  inputRoot: string,
  trackDependency?: (file: string, missing?: boolean) => void
): ResolvedExternalComposable | null {
  const sourceFile = resolveLocalComposableFile(importerFilename, source, trackDependency)
  if (!sourceFile) return null

  const ast = parseScript(readFileSync(sourceFile, 'utf8'))
  const vueAliases = collectImportAliases(ast, 'vue')
  const pageHookAliases = collectImportAliases(ast, nativePageHookSources)
  const { sharedState, moduleBindings } = collectModuleState(ast, relative(inputRoot, realpathSync(sourceFile)))
  const utilityImports: ResolvedExternalComposable['utilityImports'] = new Map()
  for (const stmt of ast.program.body) {
    if (!t.isImportDeclaration(stmt) || stmt.importKind === 'type' || !isSetupUtilityImport(stmt.source.value)) continue
    for (const specifier of stmt.specifiers) {
      if (!t.isImportSpecifier(specifier) || specifier.importKind !== 'type') {
        utilityImports.set(specifier.local.name, { source: stmt.source.value, specifier })
      }
    }
  }
  const moduleInfo = { vueAliases, pageHookAliases, sharedState, moduleBindings, sourceFile, utilityImports }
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
        return { fnNode: named, ...moduleInfo }
      }
      if (t.isIdentifier(decl) && localFunctions.has(decl.name)) {
        return { fnNode: localFunctions.get(decl.name)!, ...moduleInfo }
      }
      const converted = toFunctionDeclaration('__defaultComposable', decl)
      if (converted) return { fnNode: converted, ...moduleInfo }
    }

    if (exportName !== 'default' && t.isExportNamedDeclaration(stmt)) {
      if (stmt.declaration) {
        if (t.isFunctionDeclaration(stmt.declaration) && stmt.declaration.id?.name === exportName) {
          return { fnNode: stmt.declaration, ...moduleInfo }
        }
        if (t.isVariableDeclaration(stmt.declaration, { kind: 'const' })) {
          for (const decl of stmt.declaration.declarations) {
            if (t.isIdentifier(decl.id, { name: exportName }) && decl.init) {
              const converted = toFunctionDeclaration(exportName, decl.init)
              if (converted) return { fnNode: converted, ...moduleInfo }
            }
          }
        }
      }
      for (const spec of stmt.specifiers) {
        if (t.isExportSpecifier(spec)) {
          const exported = t.isIdentifier(spec.exported) ? spec.exported.name : spec.exported.value
          if (exported === exportName && localFunctions.has(spec.local.name)) {
          return { fnNode: localFunctions.get(spec.local.name)!, ...moduleInfo }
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

function collectImportAliases(ast: t.File, source: string | ReadonlySet<string>): Map<string, string> {
  const aliases = new Map<string, string>()
  for (const stmt of ast.program.body) {
    if (!t.isImportDeclaration(stmt) || stmt.importKind === 'type') continue
    if (typeof source === 'string' ? stmt.source.value !== source : !source.has(stmt.source.value)) continue
    for (const spec of stmt.specifiers) {
      if (t.isImportSpecifier(spec) && spec.importKind !== 'type') {
        const imported = t.isIdentifier(spec.imported) ? spec.imported.name : spec.imported.value
        aliases.set(spec.local.name, imported)
      }
    }
  }
  return aliases
}

function collectModuleState(ast: t.File, sourceFile: string) {
  const sharedState = new Map<string, SharedComposableState>()
  const moduleBindings = new Set<string>()
  traverseAST(ast, {
    Program(path) {
      for (const [name, binding] of Object.entries(path.scope.bindings)) {
        moduleBindings.add(name)
        if (binding.kind !== 'const' || !binding.constant || !binding.path.isVariableDeclarator() ||
          binding.referencePaths.some(reference => !reference.getFunctionParent() &&
            !reference.isExportSpecifier() && !reference.isExportNamedDeclaration())) continue
        const { init } = binding.path.node
        if (!t.isCallExpression(init) || init.arguments.length !== 1) continue
        const kind = getVueCallName(init, path.scope)
        if (kind !== 'ref' && kind !== 'reactive') continue
        const value = readStaticScriptValue(init.arguments[0])
        if (value === undefined || (kind === 'reactive' && (value === null || typeof value !== 'object'))) continue
        sharedState.set(name, { kind, value, key: `${sourceFile}:${name}` })
      }
      path.stop()
    }
  })
  return { sharedState, moduleBindings }
}
