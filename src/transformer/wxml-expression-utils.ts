import { parseExpression } from '@babel/parser'
import { VISITOR_KEYS, type Node } from '@babel/types'
import type { TransformContext } from '@/types/index.js'
import { nativeAttrProperty } from '@/utils/native-attrs.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/unsupported-template-utils.js'

const WXML_NODES = new Set([
  'Identifier', 'StringLiteral', 'NumericLiteral', 'BooleanLiteral', 'NullLiteral',
  'MemberExpression', 'UnaryExpression', 'BinaryExpression', 'LogicalExpression',
  'ConditionalExpression', 'ArrayExpression', 'ObjectExpression', 'ObjectProperty',
  'CallExpression'
])

export function validateWxmlExpression(expression: string, context?: TransformContext, line?: number, locateUnsupported = false): string {
  if (!context || !expression.trim()) return expression
  let containsNativeAttr = false
  try {
    const ast = parseExpression(expression)
    if (isWxmlExpression(ast, context.templateWxsModules)) return expression
    if (line !== undefined) {
      const modules = new Set<string>()
      const nativeAttrs = new Set(Array.from(context.nativeAttrs?.keys ?? [], nativeAttrProperty))
      visitWxmlExpression(ast, node => {
        if (node.type === 'Identifier' && nativeAttrs.has(node.name)) containsNativeAttr = true
        if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || node.callee.object.type !== 'Identifier') return
        const name = node.callee.object.name
        if (name !== 'wxsH' && !context.templateWxsModules?.has(name) && !context.setupInitializers?.has(name) &&
          ![context.props, context.data, context.methods, context.computed].some(table => Object.hasOwn(table, name))) modules.add(name)
      })
      if (modules.size) {
        const warnings = context.templateWxsWarnings ??= []
        for (const name of modules) {
          const message = `未声明 WXS 模块 ${name}；请使用 <wxs module="${name}"> 或在 <script setup> 中默认导入 .wxs`
          if (!warnings.some(warning => warning.line === line && warning.message === message)) warnings.push({ line, message })
        }
        return 'null'
      }
    }
  } catch {
    // Invalid JavaScript cannot be emitted as a native expression.
  }
  const capability = 'non-native WXML expression'
  recordUnsupportedTemplateFeatures(context, (locateUnsupported || containsNativeAttr) && line !== undefined ? { capability, line } : capability)
  return 'null'
}

function visitWxmlExpression(node: Node, visitor: (node: Node) => void): void {
  visitor(node)
  const fields = node as unknown as Record<string, Node | Array<Node | null> | undefined>
  for (const key of VISITOR_KEYS[node.type] ?? []) {
    const children = fields[key]
    if (Array.isArray(children)) children.forEach(child => { if (child) visitWxmlExpression(child, visitor) })
    else if (children) visitWxmlExpression(children, visitor)
  }
}

export function isWxmlExpression(node: Node, wxsModules?: ReadonlySet<string>): boolean {
  if (!WXML_NODES.has(node.type)) return false
  if (node.type === 'CallExpression') {
    const callee = node.callee
    if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier') return false
    if (callee.object.name !== 'wxsH' && !wxsModules?.has(callee.object.name)) return false
  }
  if (node.type === 'UnaryExpression' && !['!', '+', '-', '~'].includes(node.operator)) return false
  if (node.type === 'BinaryExpression' && ['in', 'instanceof', '**'].includes(node.operator)) return false
  if (node.type === 'LogicalExpression' && node.operator === '??') return false
  if (node.type === 'ObjectProperty' && node.computed) return false

  const fields = node as unknown as Record<string, Node | Array<Node | null> | undefined>
  return (VISITOR_KEYS[node.type] || []).every(key => {
    const child = fields[key]
    if (Array.isArray(child)) return child.every(value => !value || isWxmlExpression(value, wxsModules))
    return !child || isWxmlExpression(child, wxsModules)
  })
}
