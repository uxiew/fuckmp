import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { generateCode, traverseAST } from '@/utils/index.js'

/**
 * computed getter 转换工具。
 */

/**
 * 将 computed(() => expr) 这类源码片段标准化为可直接放入方法体的 return 语句。
 */
export function normalizeComputedGetter(getter: string, refs?: ReadonlySet<string>): string {
  const trimmedGetter = getter.trim()
  try {
    const fn = parseExpression(trimmedGetter)
    if (fn.type === 'ArrowFunctionExpression' || fn.type === 'FunctionExpression') {
      if (refs?.size) {
        traverseAST(t.file(t.program([t.expressionStatement(fn)])), {
          MemberExpression(path) {
            const member = path.node
            const inner = member.object
            if (member.computed || !t.isIdentifier(member.property, { name: 'value' }) ||
                !t.isMemberExpression(inner) || inner.computed || !t.isThisExpression(inner.object) ||
                !t.isIdentifier(inner.property) || !refs.has(inner.property.name)) return
            const owner = path.findParent(parent => parent.node === fn ||
              (parent.isFunction() && !parent.isArrowFunctionExpression()) || parent.isClass())
            if (owner?.node === fn) path.replaceWith(t.memberExpression(
              t.memberExpression(inner.object, t.identifier('data')), inner.property
            ))
          }
        })
      }
      return fn.body.type === 'BlockStatement'
        ? generateCode(fn.body).code.slice(1, -1).trim()
        : `return ${generateCode(fn.body).code}`
    }
  } catch {
    // 兼容直接传入函数体的调用方。
  }
  const arrowMatch = trimmedGetter.match(/^(?:async\s*)?\(?([^)]*)\)?\s*=>\s*([\s\S]*)$/)
  if (!arrowMatch) {
    return trimmedGetter
  }

  const body = (arrowMatch[2] || '').trim()
  if (body.startsWith('{') && body.endsWith('}')) {
    return body.slice(1, -1).trim()
  }

  return `return ${body}`
}
