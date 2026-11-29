/**
 * AST 基础节点类型定义。
 */

/**
 * AST节点基类
 */
export interface ASTNode {
  type: string
  start?: number
  end?: number
  loc?: SourceLocation
  name?: string
  tagName?: string
  value?: unknown
  callee?: ASTNode
  arguments?: ASTNode[]
  argument?: ASTNode | string
  attributes?: Array<{ name: string; value: string }>
  children?: ASTNode[]
  directives?: Array<{ name: string; argument?: string }>
  expression?: ASTNode | boolean
  modifiers?: string[]
  elements?: Array<ASTNode | null>
  properties?: ASTNode[]
  key?: ASTNode
  body?: ASTNode | ASTNode[]
  params?: ASTNode[]
  left?: ASTNode
  right?: ASTNode
  object?: ASTNode
  property?: ASTNode
  operator?: string
  computed?: boolean
  props?: Record<string, unknown>
  fallback?: unknown
  [key: string]: unknown
}

export function isAstNode(value: unknown): value is ASTNode {
  return !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string'
}

/**
 * 源码位置信息
 */
export interface SourceLocation {
  start: Position
  end: Position
  source?: string
}

export interface Position {
  line: number
  column: number
}
