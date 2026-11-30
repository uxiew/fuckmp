/**
 * TypeScript 类型引用解析工具。
 */

import type { CallExpression, File, Statement, TSInterfaceDeclaration, TSType, TSTypeElement, TSTypeReference, TypeParameterInstantiation, TSTypeParameterInstantiation } from '@babel/types'
import type { ScriptParseResult } from '@/parser/index.js'
import { existsSync, readFileSync } from 'fs'
import { dirname, extname, resolve } from 'path'
import { parseScript } from '@/utils/index.js'

type ResolvedType = TSType | TSInterfaceDeclaration
export type MacroTypeParameters = TypeParameterInstantiation | (Omit<TSTypeParameterInstantiation, 'params'> & { params: ResolvedType[] }) | null | undefined

/**
 * 将宏泛型参数中的本地类型引用解析为实际 AST 类型声明。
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

  function resolveNode(node: TSType, ast: File, seen: ReadonlySet<TSType>): ResolvedType {
    if (seen.has(node)) return node
    const visited = new Set([...seen, node])
    const resolveMember = (member: TSTypeElement): TSTypeElement => {
      if (member.type !== 'TSPropertySignature' || !member.typeAnnotation) return member
      const original = member.typeAnnotation.typeAnnotation
      const type = resolveNode(original, ast, visited)
      return type.type === 'TSInterfaceDeclaration' ? member : {
        ...member, typeAnnotation: { ...member.typeAnnotation, typeAnnotation: type }
      }
    }
    if (node.type === 'TSTypeLiteral') return { ...node, members: node.members.map(resolveMember) }
    if (node.type === 'TSUnionType') {
      return { ...node, types: node.types.map(type => {
        const resolved = resolveNode(type, ast, visited)
        return resolved.type === 'TSInterfaceDeclaration' ? type : resolved
      }) }
    }
    if (node.type !== 'TSTypeReference' || node.typeParameters?.params.length) return node
    const name = getTypeReferenceName(node)
    if (!name) return node
    const local = findLocalTypeDeclaration(ast, name)
    const imported = !local && ast === parseResult.ast ? findImportedTypeDeclaration(parseResult, name, filename) : null
    const resolved = local || imported?.declaration
    const source = imported?.ast ?? ast
    if (!resolved) return node
    if (resolved.type !== 'TSInterfaceDeclaration') return resolveNode(resolved, source, visited)
    return { ...resolved, body: { ...resolved.body, body: resolved.body.body.map(member => {
      if (member.type !== 'TSPropertySignature' || !member.typeAnnotation) return member
      const type = resolveNode(member.typeAnnotation.typeAnnotation, source, visited)
      return type.type === 'TSInterfaceDeclaration' ? member : {
        ...member, typeAnnotation: { ...member.typeAnnotation, typeAnnotation: type }
      }
    }) } }
  }

  return {
    ...typeParameters,
    params: [resolveNode(firstParam, parseResult.ast, new Set()), ...typeParameters.params.slice(1)]
  }
}

/**
 * 获取简单类型引用名，如 Props。
 */
function getTypeReferenceName(typeNode: TSTypeReference): string {
  const typeName = typeNode.typeName
  return typeName?.type === 'Identifier' ? typeName.name : ''
}

/**
 * 在当前 SFC 脚本中查找本地 interface 或 type alias。
 */
function findLocalTypeDeclaration(ast: File, typeName: string): ResolvedType | null {
  const body = ast?.program?.body || []

  for (const statement of body) {
    const declaration = unwrapTypeDeclaration(statement, typeName)
    if (declaration) return declaration
  }

  return null
}

/**
 * 在相对 import type 文件中查找 interface 或 type alias。
 */
function findImportedTypeDeclaration(parseResult: ScriptParseResult, typeName: string, filename?: string): { declaration: ResolvedType; ast: File } | null {
  if (!filename) return null

  for (const [source, importInfo] of parseResult.imports) {
    if (!source.startsWith('.')) continue

    const matchedSpecifier = importInfo.specifiers.find(spec => spec.local === typeName)
    if (!matchedSpecifier) continue

    const importedName = matchedSpecifier.imported || matchedSpecifier.local
    const importedFile = resolveImportFile(filename, source)
    if (!importedFile) continue

    try {
      const ast = parseScript(readFileSync(importedFile, 'utf8'))
      const declaration = findLocalTypeDeclaration(ast, importedName)
      if (declaration) return { declaration, ast }
    } catch {
      return null
    }
  }

  return null
}

/**
 * 解析相对类型导入文件路径。
 */
function resolveImportFile(filename: string, source: string): string {
  const basePath = resolve(dirname(filename), source)
  const candidates = extname(basePath)
    ? [basePath]
    : [`${basePath}.ts`, `${basePath}.d.ts`, `${basePath}.tsx`, resolve(basePath, 'index.ts')]

  return candidates.find(candidate => existsSync(candidate)) || ''
}

/**
 * 从普通或 export 包裹的 TS 声明中提取可复用类型节点。
 */
function unwrapTypeDeclaration(statement: Statement, typeName: string): ResolvedType | null {
  const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
  if (declaration?.type === 'TSInterfaceDeclaration' && declaration.id?.name === typeName) {
    return declaration
  }

  if (declaration?.type === 'TSTypeAliasDeclaration' && declaration.id?.name === typeName) {
    return declaration.typeAnnotation
  }

  return null
}
