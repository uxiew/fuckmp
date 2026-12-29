/**
 * 跨文件本地 composable 模块解析工具。
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import * as t from '@babel/types'
import { NATIVE_PAGE_LIFECYCLE_HOOKS } from '@/types/index.js'
import { parseScript, projectRelativePath, traverseAST } from '@/utils/index.js'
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

const packageSourcePattern = /^(?![.~#/])(@[^/]+\/[^/]+|[^/@][^/]*)(?:\/(.+))?$/
const composableExportConditions = new Set(['fuckmp', 'miniprogram', 'vue', 'import', 'default'])

export const allowedComposableGlobals = new Set([
  'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON',
  'Date', 'setTimeout', 'clearTimeout', 'isNaN', 'parseInt', 'parseFloat', 'globalThis', 'wx'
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
function probeScriptCandidates(basePath: string, trackDependency?: (file: string, missing?: boolean) => void): string | null {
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
 * 解析相对路径的本地 composable 模块文件路径。
 */
export function resolveLocalComposableFile(importerFilename: string, source: string, trackDependency?: (file: string, missing?: boolean) => void): string | null {
  if (!source.startsWith('.')) return null
  return probeScriptCandidates(resolve(dirname(importerFilename), source), trackDependency)
}

function selectComposableExportTarget(value: unknown): { target: string; hasFuckmpCondition: boolean } | undefined {
  if (typeof value === 'string') return { target: value, hasFuckmpCondition: false }
  if (Array.isArray(value)) {
    for (const item of value) {
      const selected = selectComposableExportTarget(item)
      if (selected) return selected
    }
    return undefined
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const explicitFuckmp = Object.hasOwn(record, 'fuckmp') && record.fuckmp !== null
    for (const [key, target] of Object.entries(record)) {
      if (!composableExportConditions.has(key)) continue
      if (target === null) return undefined
      const selected = selectComposableExportTarget(target)
      if (selected) {
        return { target: selected.target, hasFuckmpCondition: explicitFuckmp || selected.hasFuckmpCondition || key === 'fuckmp' }
      }
    }
  }
  return undefined
}

function matchPackageExport(exportsField: unknown, subpath: string): { target: string; hasFuckmpCondition: boolean } | undefined {
  if (exportsField !== null && typeof exportsField === 'object' && !Array.isArray(exportsField)) {
    const map = exportsField as Record<string, unknown>
    if (Object.keys(map).some(key => key.startsWith('.'))) {
      if (Object.hasOwn(map, subpath)) return selectComposableExportTarget(map[subpath])
      const patterns = Object.keys(map).filter(key => key.includes('*')).sort((a, b) =>
        b.indexOf('*') - a.indexOf('*') || b.length - a.length)
      for (const key of patterns) {
        const [head, tail = ''] = key.split('*')
        if (!head || !subpath.startsWith(head) || !subpath.endsWith(tail) || subpath.length <= head.length + tail.length) continue
        const matched = selectComposableExportTarget(map[key])
        if (matched) {
          return {
            target: matched.target.replaceAll('*', subpath.slice(head.length, subpath.length - tail.length)),
            hasFuckmpCondition: matched.hasFuckmpCondition
          }
        }
      }
      return undefined
    }
  }
  return subpath === '.' ? selectComposableExportTarget(exportsField) : undefined
}

function findFuckmpPackageRoot(importerFilename: string, source: string): {
  pkgName: string
  subpath: string | undefined
  root: string
  manifest: Record<string, unknown>
  declaresFuckmpDep: boolean
} | null {
  const match = packageSourcePattern.exec(source)
  if (!match || isAbsolute(source)) return null
  const pkgName = match[1]!
  let paths: string[] | null
  try {
    paths = createRequire(resolve(importerFilename)).resolve.paths(pkgName)
  } catch {
    return null
  }
  const root = paths?.map(dir => join(dir, pkgName)).find(dir => existsSync(join(dir, 'package.json')))
  if (!root) return null
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>
    const peerDeps = manifest.peerDependencies as Record<string, unknown> | undefined
    const deps = manifest.dependencies as Record<string, unknown> | undefined
    const declaresFuckmpDep = Boolean(
      (peerDeps && typeof peerDeps === 'object' && Object.hasOwn(peerDeps, 'fuckmp')) ||
      (deps && typeof deps === 'object' && Object.hasOwn(deps, 'fuckmp'))
    )
    return { pkgName, subpath: match[2], root, manifest, declaresFuckmpDep }
  } catch {
    return null
  }
}

/**
 * 判断导入源是否指向声明了 fuckmp 生态兼容的已安装包。
 */
export function isFuckmpComposablePackage(importerFilename: string, source: string): boolean {
  const found = findFuckmpPackageRoot(importerFilename, source)
  if (!found) return false
  if (found.declaresFuckmpDep) return true
  if (!Object.hasOwn(found.manifest, 'exports')) return false
  const matched = matchPackageExport(found.manifest.exports, found.subpath ? `./${found.subpath}` : '.')
  return Boolean(matched?.hasFuckmpCondition)
}

function resolvePackageComposableFile(
  importerFilename: string,
  source: string,
  trackDependency?: (file: string, missing?: boolean) => void
): { sourceFile: string; stateKeyPrefix: string; packageRoot: string } | null {
  const found = findFuckmpPackageRoot(importerFilename, source)
  if (!found) return null
  const { pkgName, subpath, root, manifest, declaresFuckmpDep } = found
  let entry: string | undefined
  let hasFuckmpExport = false
  if (Object.hasOwn(manifest, 'exports')) {
    const matched = matchPackageExport(manifest.exports, subpath ? `./${subpath}` : '.')
    entry = matched?.target
    hasFuckmpExport = Boolean(matched?.hasFuckmpCondition)
    if (typeof entry !== 'string' || !entry.startsWith('./')) return null
  } else {
    entry = subpath ?? [manifest.module, manifest.main, 'index.ts', 'index.js'].find((v): v is string => typeof v === 'string')
  }
  if (!declaresFuckmpDep && !hasFuckmpExport) return null
  if (typeof entry !== 'string') return null
  const candidateBase = resolve(root, entry)
  const inside = relative(root, candidateBase)
  if (inside.startsWith(`..${sep}`) || isAbsolute(inside) || inside.split(sep).includes('node_modules')) return null
  const resolvedFile = probeScriptCandidates(candidateBase, trackDependency)
  if (!resolvedFile) return null
  const relNormalized = relative(root, resolvedFile).replace(/\\/g, '/')
  if (relNormalized.startsWith('../') || isAbsolute(relNormalized)) return null
  return { sourceFile: resolvedFile, stateKeyPrefix: `${pkgName}/${relNormalized}`, packageRoot: root }
}

/**
 * 解析并校验 composable 形参（支持带静态标量默认值的可选参数）与调用实参映射。
 */
export function resolveComposableArguments(
  params: t.FunctionDeclaration['params'],
  callArgs: t.CallExpression['arguments']
): { values: Map<string, t.Expression>; paramNames: string[] } | null {
  if (callArgs.length > params.length) return null
  const values = new Map<string, t.Expression>()
  const paramNames: string[] = []
  for (let index = 0; index < params.length; index++) {
    const param = params[index]!
    let name: string
    let fallback: t.Expression | undefined
    if (t.isIdentifier(param)) {
      name = param.name
    } else if (t.isAssignmentPattern(param) && t.isIdentifier(param.left)) {
      name = param.left.name
      fallback = param.right
    } else {
      return null
    }
    const rawArg = index < callArgs.length ? callArgs[index] : fallback
    if (!rawArg) return null
    const staticVal = readStaticScriptValue(rawArg)
    if (staticVal === undefined || (staticVal !== null && typeof staticVal === 'object')) {
      return null
    }
    paramNames.push(name)
    values.set(name, t.valueToNode(staticVal))
  }
  return { values, paramNames }
}

/**
 * 从本地模块或 fuckmp 生态源码包加载指定导出名（或 default）的 composable 函数声明。
 */
export function loadExternalComposable(
  importerFilename: string,
  source: string,
  exportName: string | 'default',
  inputRoot: string,
  trackDependency?: (file: string, missing?: boolean) => void,
  seen = new Set<string>(),
  enclosingPackage?: { root: string; pkgName: string }
): ResolvedExternalComposable | null {
  let sourceFile: string | null
  let stateKeyPrefix: string
  let packageContext = enclosingPackage
  if (source.startsWith('.')) {
    sourceFile = resolveLocalComposableFile(importerFilename, source, trackDependency)
    if (!sourceFile) return null
    if (packageContext) {
      const relInPkg = relative(packageContext.root, sourceFile).replace(/\\/g, '/')
      if (relInPkg.startsWith('../') || isAbsolute(relInPkg) || relInPkg.split('/').includes('node_modules')) {
        return null
      }
      stateKeyPrefix = `${packageContext.pkgName}/${relInPkg}`
    } else {
      stateKeyPrefix = projectRelativePath(inputRoot, sourceFile)
    }
  } else {
    const pkgResolved = resolvePackageComposableFile(importerFilename, source, trackDependency)
    if (!pkgResolved) return null
    sourceFile = pkgResolved.sourceFile
    stateKeyPrefix = pkgResolved.stateKeyPrefix
    const pkgName = packageSourcePattern.exec(source)?.[1] ?? source
    packageContext = { root: pkgResolved.packageRoot, pkgName }
  }

  const visitKey = `${realpathSync(sourceFile)}:${exportName}`
  if (seen.has(visitKey)) return null
  seen.add(visitKey)

  const ast = parseScript(readFileSync(sourceFile, 'utf8'))
  const vueAliases = collectImportAliases(ast, 'vue')
  const pageHookAliases = collectImportAliases(ast, nativePageHookSources)
  const { sharedState, moduleBindings } = collectModuleState(ast, stateKeyPrefix)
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
          if (exported !== exportName) continue
          if (stmt.source) {
            return loadExternalComposable(sourceFile, stmt.source.value, spec.local.name, inputRoot, trackDependency, seen, packageContext)
          }
          if (localFunctions.has(spec.local.name)) {
            return { fnNode: localFunctions.get(spec.local.name)!, ...moduleInfo }
          }
        }
      }
    } else if (exportName !== 'default' && t.isExportAllDeclaration(stmt) && stmt.exportKind !== 'type') {
      const forwarded = loadExternalComposable(sourceFile, stmt.source.value, exportName, inputRoot, trackDependency, seen, packageContext)
      if (forwarded) return forwarded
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
