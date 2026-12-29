/**
 * 模板 JS 数组/字符串方法到 WXS `wxsH.*` 辅助调用的静态 AST 降级工具。
 */

import { parseExpression } from '@babel/parser'
import { VISITOR_KEYS, type CallExpression, type Expression, type Node } from '@babel/types'
import type { TransformContext } from '@/types/index.js'

interface WxsMethodSpec {
  minArgs: number
  maxArgs: number
}

const WXS_METHOD_SPECS: Readonly<Record<string, WxsMethodSpec>> = {
  includes: { minArgs: 1, maxArgs: 2 },
  indexOf: { minArgs: 1, maxArgs: 2 },
  toString: { minArgs: 0, maxArgs: 0 },
  startsWith: { minArgs: 1, maxArgs: 2 },
  endsWith: { minArgs: 1, maxArgs: 2 },
  slice: { minArgs: 0, maxArgs: 2 },
  join: { minArgs: 0, maxArgs: 1 },
  trim: { minArgs: 0, maxArgs: 0 }
}

function rootReceiverIdentifier(node: Expression): string | undefined {
  let cursor: Expression = node
  while (cursor.type === 'MemberExpression') {
    cursor = cursor.object
  }
  return cursor.type === 'Identifier' ? cursor.name : undefined
}

function isEligibleWxsMethodCall(
  node: CallExpression,
  wxsModules?: ReadonlySet<string>
): { method: string; receiver: Expression; args: Expression[] } | null {
  const callWithOptional = node as CallExpression & { optional?: boolean }
  if (callWithOptional.optional) return null
  const callee = node.callee
  if (callee.type !== 'MemberExpression' || callee.computed) return null
  const memberWithOptional = callee as typeof callee & { optional?: boolean }
  if (memberWithOptional.optional || callee.property.type !== 'Identifier') return null

  const method = callee.property.name
  if (!Object.hasOwn(WXS_METHOD_SPECS, method)) return null
  const spec = WXS_METHOD_SPECS[method]!
  if (node.arguments.length < spec.minArgs || node.arguments.length > spec.maxArgs) return null

  const rootName = rootReceiverIdentifier(callee.object)
  if (rootName === 'wxsH' || (rootName && wxsModules?.has(rootName))) return null

  const args: Expression[] = []
  for (const arg of node.arguments) {
    if (arg.type === 'SpreadElement' || arg.type === 'ArgumentPlaceholder') return null
    args.push(arg as Expression)
  }

  return { method, receiver: callee.object, args }
}

function collectPositionedChildren(node: Node): Node[] {
  const fields = node as unknown as Record<string, Node | Array<Node | null> | undefined>
  const children: Node[] = []
  for (const key of VISITOR_KEYS[node.type] ?? []) {
    const value = fields[key]
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && item.start != null && item.end != null) children.push(item)
      }
    } else if (value && value.start != null && value.end != null) {
      children.push(value)
    }
  }
  return children.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
}

/**
 * 将受支持的模板数组/字符串方法调用自底向上重写为 `wxsH.<method>(receiver, ...args)`。
 */
export function lowerJsMethodsToWxs(expression: string, context?: TransformContext): string {
  if (!expression.trim() || !expression.includes('.')) return expression
  let ast: Expression
  try {
    ast = parseExpression(expression)
  } catch {
    return fallbackRegexLowerJsMethods(expression, context)
  }

  let lowered = false
  const wxsModules = context?.templateWxsModules

  const rewrite = (node: Node): string => {
    if (node.type === 'CallExpression') {
      const matched = isEligibleWxsMethodCall(node, wxsModules)
      if (matched) {
        lowered = true
        const receiverCode = rewrite(matched.receiver)
        const argCodes = matched.args.map(arg => rewrite(arg))
        return argCodes.length > 0
          ? `wxsH.${matched.method}(${receiverCode}, ${argCodes.join(', ')})`
          : `wxsH.${matched.method}(${receiverCode})`
      }
    }

    const start = node.start ?? 0
    const end = node.end ?? expression.length
    const children = collectPositionedChildren(node)
    if (children.length === 0) return expression.slice(start, end)

    let out = ''
    let cursor = start
    let changed = false
    for (const child of children) {
      const childStart = child.start ?? cursor
      const childEnd = child.end ?? cursor
      if (childStart < cursor) continue
      const originalChild = expression.slice(childStart, childEnd)
      const nextChild = rewrite(child)
      if (nextChild !== originalChild) changed = true
      out += expression.slice(cursor, childStart) + nextChild
      cursor = childEnd
    }
    if (!changed) return expression.slice(start, end)
    out += expression.slice(cursor, end)
    return out
  }

  const output = rewrite(ast)
  if (lowered && context) context._needsWxsHelpers = true
  return output
}

function fallbackRegexLowerJsMethods(expression: string, context?: TransformContext): string {
  return expression.replace(
    /([\w.]+)\.(includes|indexOf|toString|startsWith|endsWith|slice|join|trim)\s*\(([^)]*)\)/g,
    (match, obj: string, method: string, args: string) => {
      const root = obj.split('.')[0] ?? ''
      if (root === 'wxsH' || context?.templateWxsModules?.has(root)) return match
      if (context) context._needsWxsHelpers = true
      const trimmedArgs = args.trim()
      if ((method === 'toString' || method === 'trim' || method === 'join' || method === 'slice') && !trimmedArgs) {
        return `wxsH.${method}(${obj})`
      }
      return `wxsH.${method}(${obj}, ${args})`
    }
  )
}
