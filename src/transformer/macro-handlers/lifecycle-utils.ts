/**
 * 生命周期宏处理器纯函数工具。
 */

import { parseExpression } from '@babel/parser'
import type { Node } from '@babel/types'
import { printNativeFunction } from '@/parser/native-function-codegen.js'
import { LIFECYCLE_MAP, NATIVE_RETURN_VALUE_PAGE_HOOKS } from '@/types/index.js'
import { generateCode, logger } from '@/utils/index.js'

/**
 * 从生命周期宏参数中提取可注入到小程序生命周期中的回调代码。
 */
export function extractLifecycleCallback(node: Node, hookName?: string): string {
  const preserveReturn = Boolean(hookName && NATIVE_RETURN_VALUE_PAGE_HOOKS.has(hookName))
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') {
    if (preserveReturn) {
      return wrapReturnValueCallback(`(${printNativeFunction(node, '<lifecycle>')}).call(this, ...arguments)`)
    }
    const options = { comments: false, jsescOption: { quotes: 'single' as const } }
    if (node.body.type !== 'BlockStatement' && !node.params?.length && !node.async) {
      return generateCode(node.body, options).code
    }
    if (node.body.type === 'BlockStatement' && node.body.body.length === 1 &&
      node.body.body[0]?.type === 'ExpressionStatement' && !node.params?.length && !node.async) {
      return generateCode(node.body.body[0].expression, options).code
    }
    return extractCallbackFunctionString(printNativeFunction(node, '<lifecycle>'))
  }

  if (node.type === 'Identifier') {
    return preserveReturn
      ? wrapReturnValueCallback(`this.${node.name}.apply(this, arguments)`)
      : `this.${node.name}()`
  }

  if (node.type === 'StringLiteral' && typeof node.value === 'string') {
    return preserveReturn
      ? extractReturnValueCallbackString(node.value)
      : extractCallbackFunctionString(node.value)
  }

  return '// 无效的回调函数'
}

/**
 * 获取对应的小程序生命周期钩子。
 */
export function resolveMiniprogramLifecycleHook(vueHook: string, isPage: boolean): string {
  const mapping = LIFECYCLE_MAP[vueHook as keyof typeof LIFECYCLE_MAP]

  if (!mapping) {
    logger.warn(`未知的 Vue 生命周期钩子: ${vueHook}`)
    return 'unknown'
  }

  if (isPage) {
    switch (vueHook) {
      case 'onMounted':
        return 'onReady'
      case 'onUnmounted':
        return 'onUnload'
      case 'onActivated':
        return 'onShow'
      case 'onDeactivated':
        return 'onHide'
      default:
        return mapping
    }
  }

  switch (vueHook) {
    case 'onBeforeMount':
      return 'created'
    case 'onBeforeUnmount':
    case 'onUnmounted':
      return 'detached'
    case 'onActivated':
      return 'pageLifetimes.show'
    case 'onDeactivated':
      return 'pageLifetimes.hide'
    default:
      return mapping
  }
}

function wrapReturnValueCallback(invocation: string): string {
  return `{ const __fmpNextResult = ${invocation}; if (__fmpNextResult !== undefined) __fmpHookResult = __fmpNextResult; }`
}

function extractReturnValueCallbackString(source: string): string {
  const trimmed = source.trim()
  if (!trimmed) return '// 空生命周期回调'
  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    return wrapReturnValueCallback(`this.${trimmed}.apply(this, arguments)`)
  }
  const withoutTrailingSemicolon = trimmed.replace(/;\s*$/, '')
  let expression
  try {
    expression = parseExpression(withoutTrailingSemicolon)
  } catch {
    return wrapReturnValueCallback(withoutTrailingSemicolon)
  }
  if (expression.type === 'FunctionExpression' || expression.type === 'ArrowFunctionExpression') {
    return wrapReturnValueCallback(`(${withoutTrailingSemicolon}).call(this, ...arguments)`)
  }
  return wrapReturnValueCallback(withoutTrailingSemicolon)
}

function extractCallbackFunctionString(source: string): string {
  const trimmed = source.trim()
  if (!trimmed) return '// 空生命周期回调'
  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) return `this.${trimmed}()`

  let expression
  try {
    expression = parseExpression(trimmed)
  } catch {
    return trimmed
  }
  if (expression.type !== 'FunctionExpression' && expression.type !== 'ArrowFunctionExpression') return trimmed
  if (!expression.async && !expression.params.length && expression.body.type === 'BlockStatement' &&
    !expression.body.directives.length && expression.body.body.length === 1 &&
    expression.body.body[0]?.type === 'ExpressionStatement') {
    return trimmed.slice(expression.body.start! + 1, expression.body.end! - 1).trim()
  }
  return `(${trimmed}).call(this, ...arguments);`
}
