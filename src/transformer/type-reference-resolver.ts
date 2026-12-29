/**
 * TypeScript 类型引用跨文件递归解析工具。
 *
 * 支持在 SFC 及其相对路径导入的类型模块之间多跳追踪 `import type` / `import` 与
 * `export { type X } from './other'` / `export * from './other'`，避免组件库跨目录共享类型别名
 * （例如 `collapse-item/types.ts` 引用 `../collapse/types.ts` 的 `string | number` 联合类型）
 * 因停留在未展开的 `TSTypeReference` 而被误判为 `Object` 属性。
 */

import type {
  CallExpression,
  File,
  Statement,
  TSInterfaceDeclaration,
  TSType,
  TSTypeElement,
  TSTypeParameterInstantiation,
  TSTypeReference,
  TypeParameterInstantiation
} from '@babel/types'
import type { ScriptParseResult } from '@/parser/index.js'
import { existsSync, readFileSync } from 'fs'
import { dirname, extname, resolve } from 'path'
import { parseScript } from '@/utils/index.js'

type ResolvedType = TSType | TSInterfaceDeclaration
export type MacroTypeParameters =
  | TypeParameterInstantiation
  | (Omit<TSTypeParameterInstantiation, 'params'> & { params: ResolvedType[] })
  | null
  | undefined

interface TypeLookupHit {
  declaration: ResolvedType
  ast: File
  filePath?: string
}

/**
 * 将宏泛型参数中的本地或跨相对模块类型引用解析为实际 AST 类型声明。
 */
export function resolveTypeReferenceParameters(
  typeParameters: CallExpression['typeParameters'],
  parseResult: ScriptParseResult,
  filename?: string
): MacroTypeParameters {
  const firstParam = typeParameters?.params?.[0]
  if (typeParameters?.type !== 'TSTypeParameterInstantiation' || !firstParam) {
    return typeParameters
  }

  const astCache = new Map<string, File>()

  function readModuleAst(filePath: string): File | null {
    const cached = astCache.get(filePath)
    if (cached) return cached
    try {
      const parsed = parseScript(readFileSync(filePath, 'utf8'))
      astCache.set(filePath, parsed)
      return parsed
    } catch {
      return null
    }
  }

  function resolveMembers(
    members: TSTypeElement[],
    ast: File,
    currentFile: string | undefined,
    visitedNodes: ReadonlySet<TSType>,
    seenSymbols: ReadonlySet<string>
  ): TSTypeElement[] {
    return members.map(member => {
      if (member.type !== 'TSPropertySignature' || !member.typeAnnotation) return member
      const type = resolveNode(member.typeAnnotation.typeAnnotation, ast, currentFile, visitedNodes, seenSymbols)
      return type.type === 'TSInterfaceDeclaration'
        ? member
        : { ...member, typeAnnotation: { ...member.typeAnnotation, typeAnnotation: type } }
    })
  }

  function resolveNode(
    node: TSType,
    ast: File,
    currentFile: string | undefined,
    seenNodes: ReadonlySet<TSType>,
    seenSymbols: ReadonlySet<string>
  ): ResolvedType {
    if (seenNodes.has(node)) return node
    const visitedNodes = new Set([...seenNodes, node])

    if (node.type === 'TSTypeLiteral') {
      return { ...node, members: resolveMembers(node.members, ast, currentFile, visitedNodes, seenSymbols) }
    }
    if (node.type === 'TSUnionType') {
      return {
        ...node,
        types: node.types.map(type => {
          const resolved = resolveNode(type, ast, currentFile, visitedNodes, seenSymbols)
          return resolved.type === 'TSInterfaceDeclaration' ? type : resolved
        })
      }
    }
    if (node.type !== 'TSTypeReference' || node.typeParameters?.params.length) return node

    const name = getTypeReferenceName(node)
    if (!name) return node
    const symbolKey = `${currentFile ?? '<inline>'}::${name}`
    if (seenSymbols.has(symbolKey)) return node
    const nextSymbols = new Set([...seenSymbols, symbolKey])

    const hit = findTypeInModule(ast, name, currentFile, readModuleAst, new Set())
    if (!hit) return node

    if (hit.declaration.type !== 'TSInterfaceDeclaration') {
      return resolveNode(hit.declaration, hit.ast, hit.filePath, visitedNodes, nextSymbols)
    }

    return {
      ...hit.declaration,
      body: {
        ...hit.declaration.body,
        body: resolveMembers(hit.declaration.body.body, hit.ast, hit.filePath, visitedNodes, nextSymbols)
      }
    }
  }

  return {
    ...typeParameters,
    params: [resolveNode(firstParam, parseResult.ast, filename, new Set(), new Set()), ...typeParameters.params.slice(1)]
  }
}

function getTypeReferenceName(typeNode: TSTypeReference): string {
  return typeNode.typeName.type === 'Identifier' ? typeNode.typeName.name : ''
}

function findTypeInModule(
  ast: File,
  typeName: string,
  currentFile: string | undefined,
  readModuleAst: (filePath: string) => File | null,
  visitedFiles: Set<string>
): TypeLookupHit | null {
  const visitKey = `${currentFile ?? '<root>'}::${typeName}`
  if (visitedFiles.has(visitKey)) return null
  visitedFiles.add(visitKey)

  const local = findLocalTypeDeclaration(ast, typeName)
  if (local) {
    return { declaration: local, ast, ...(currentFile && { filePath: currentFile }) }
  }

  if (!currentFile) return null

  for (const statement of ast.program.body) {
    if (statement.type === 'ImportDeclaration' && statement.source.value.startsWith('.')) {
      for (const spec of statement.specifiers) {
        if (spec.local.name !== typeName) continue
        const importedName =
          spec.type === 'ImportSpecifier'
            ? spec.imported.type === 'Identifier'
              ? spec.imported.name
              : spec.imported.value
            : spec.local.name
        const found = lookupTargetModule(currentFile, statement.source.value, importedName, readModuleAst, visitedFiles)
        if (found) return found
      }
    } else if (statement.type === 'ExportNamedDeclaration' && statement.source?.value.startsWith('.')) {
      for (const spec of statement.specifiers) {
        if (spec.type !== 'ExportSpecifier') continue
        const exportedName = spec.exported.type === 'Identifier' ? spec.exported.name : spec.exported.value
        if (exportedName !== typeName) continue
        const found = lookupTargetModule(currentFile, statement.source.value, spec.local.name, readModuleAst, visitedFiles)
        if (found) return found
      }
    } else if (statement.type === 'ExportAllDeclaration' && statement.source.value.startsWith('.')) {
      const found = lookupTargetModule(currentFile, statement.source.value, typeName, readModuleAst, visitedFiles)
      if (found) return found
    }
  }

  return null
}

function lookupTargetModule(
  currentFile: string,
  source: string,
  symbolName: string,
  readModuleAst: (filePath: string) => File | null,
  visitedFiles: Set<string>
): TypeLookupHit | null {
  const targetFile = resolveImportFile(currentFile, source)
  const targetAst = targetFile ? readModuleAst(targetFile) : null
  if (!targetFile || !targetAst) return null
  return findTypeInModule(targetAst, symbolName, targetFile, readModuleAst, visitedFiles)
}

function findLocalTypeDeclaration(ast: File, typeName: string): ResolvedType | null {
  for (const statement of ast.program.body) {
    const declaration = unwrapTypeDeclaration(statement, typeName)
    if (declaration) return declaration
  }
  return null
}

function resolveImportFile(filename: string, source: string): string {
  const stripped = source.replace(/\.(?:m?js|cjs)$/i, '')
  const rawCandidates = source === stripped ? [source] : [source, stripped]

  for (const candidateSource of rawCandidates) {
    const basePath = resolve(dirname(filename), candidateSource)
    const candidates = extname(basePath)
      ? [basePath]
      : [`${basePath}.ts`, `${basePath}.d.ts`, `${basePath}.tsx`, resolve(basePath, 'index.ts')]
    const hit = candidates.find(candidate => existsSync(candidate))
    if (hit) return hit
  }

  return ''
}

function unwrapTypeDeclaration(statement: Statement, typeName: string): ResolvedType | null {
  const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
  if (declaration?.type === 'TSInterfaceDeclaration' && declaration.id.name === typeName) {
    return declaration
  }
  if (declaration?.type === 'TSTypeAliasDeclaration' && declaration.id.name === typeName) {
    return declaration.typeAnnotation
  }
  return null
}
