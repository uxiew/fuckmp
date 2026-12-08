/**
 * CodeGenerator 轻量代码片段工具。
 */
import { NATIVE_RETURN_VALUE_PAGE_HOOKS, type TransformContext } from '@/types/index.js'
import type { RuntimeInjectionConfig } from '../runtime-injector'
import { posix } from 'node:path'
import { parseExpression } from '@babel/parser'

/**
 * 代码文件头生成所需选项。
 */
export interface CodeFileHeaderOptions {
  /** 目标平台。 */
  target: string
  /** 是否启用严格模式。 */
  strict: boolean
}

/**
 * 生成编译产物文件头。
 */
export function generateCodeFileHeader(
  config: Pick<RuntimeInjectionConfig, 'runtimeVersion'>,
  options: CodeFileHeaderOptions
): string {
  const timestamp = new Date().toISOString()
  return `// 由 Vue3 微信小程序编译器自动生成
// 编译时间: ${timestamp}
// 运行时版本: ${config.runtimeVersion}
// 目标平台: ${options.target}
${options.strict ? "'use strict';" : ''}
`
}

/**
 * 根据页面/组件输出路径计算运行时注入文件相对路径。
 */
export function getRelativeRuntimePath(filePath: string, runtimePath = 'runtime-injection.js'): string {
  const path = posix.relative(posix.dirname(filePath), runtimePath)
  return path.startsWith('../') ? path : './' + path
}

/**
 * 映射 Vue prop 类型到小程序类型构造函数名。
 */
export function mapVueTypeToMiniProgram(vueType: unknown): string {
  if (!vueType) return 'Object'

  if (typeof vueType === 'string') {
    return mapTypeName(vueType)
  }

  if (typeof vueType === 'function') {
    return mapTypeName(vueType.name)
  }

  return 'Object'
}

/**
 * 过滤小程序选项中的空值和无效生命周期占位。
 */
export function filterInvalidOptions(options: Record<string, unknown>): Record<string, unknown> {
  const filtered: Record<string, unknown> = {}

  Object.entries(options).forEach(([key, value]) => {
    if (
      ['attached', 'onReady', 'onShow', 'onHide', 'onUnload'].includes(key) &&
      typeof value === 'string' &&
      value.includes('无效的回调函数')
    ) {
      return
    }

    if ((value !== null && value !== undefined && value !== '') || Array.isArray(value)) {
      filtered[key] = value
    }
  })

  return filtered
}

/**
 * 将编译出的 computed getter 转成小程序可调用方法。
 */
export function createComputedOptions(computed?: Record<string, { getter?: string }>): Record<string, string> {
  if (!computed || Object.keys(computed).length === 0) {
    return {}
  }

  const result: Record<string, string> = {}
  Object.entries(computed).forEach(([name, comp]) => {
    if (comp && comp.getter) {
      result[`get${name.charAt(0).toUpperCase() + name.slice(1)}`] = asComputedMethod(comp.getter)
    }
  })
  return result
}

function asComputedMethod(getter: string): string {
  try {
    const expression = parseExpression(getter)
    if (expression.type === 'FunctionExpression' || expression.type === 'ArrowFunctionExpression') return getter
  } catch {
    // 编译上下文中的 getter 也可以是方法体。
  }
  return `function() {\n${getter}\n}`
}

/**
 * 将编译出的 watcher 转成小程序 observers 选项。
 */
export function createWatcherOptions(watchers?: Record<string, unknown>): { observers?: Record<string, unknown> } {
  if (!watchers || Object.keys(watchers).length === 0) {
    return {}
  }

  return {
    observers: watchers
  }
}

/**
 * 将已映射的小程序生命周期 handler 转成页面/组件 options。
 */
interface NativeLifecycleOptions {
  [name: string]: string | Record<string, string> | undefined
  lifetimes?: Record<string, string>
  pageLifetimes?: Record<string, string>
  onLaunch?: string
}

export function createLifecycleOptions(lifecycle?: Record<string, string>): NativeLifecycleOptions {
  if (!lifecycle || Object.keys(lifecycle).length === 0) {
    return {}
  }

  const result: NativeLifecycleOptions = {}

  Object.entries(lifecycle).forEach(([hookName, handler]) => {
    if (!handler || typeof handler !== 'string' || !handler.trim()) {
      return
    }

    if (hookName === 'onLoad') {
      result[hookName] = `function(options) {\n    ${handler.trim()}\n  }`
    } else if (NATIVE_RETURN_VALUE_PAGE_HOOKS.has(hookName)) {
      result[hookName] = `function() {\n    let __fmpHookResult;\n    ${handler.trim()}\n    return __fmpHookResult;\n  }`
    } else if (hookName.startsWith('pageLifetimes.')) {
      const pageLifetimeName = hookName.replace('pageLifetimes.', '')
      result.pageLifetimes ??= {}
      result.pageLifetimes[pageLifetimeName] = `function() {\n    ${handler.trim()}\n  }`
    } else if (['created', 'attached', 'ready', 'detached', 'moved'].includes(hookName)) {
      result.lifetimes ??= {}
      result.lifetimes[hookName] = `function() {\n    ${handler.trim()}\n  }`
    } else {
      result[hookName] = `function() {\n    ${handler.trim()}\n  }`
    }
  })

  return result
}

/**
 * 将 Vue props 定义转成小程序 Component.properties。
 */
export function createPropertyOptions(props?: TransformContext['props']): Record<string, { type: string; value: unknown }> {
  if (!props || Object.keys(props).length === 0) {
    return {}
  }

  const result: Record<string, { type: string; value: unknown }> = {}
  Object.entries(props).forEach(([name, prop]) => {
    result[name] = {
      type: typeof prop !== 'function' && prop.type === null
        ? 'null'
        : mapVueTypeToMiniProgram(typeof prop === 'function' ? undefined : prop.type),
      value: typeof prop === 'function' ? undefined : prop.default
    }
  })
  return result
}

/**
 * 将类型名规整为小程序类型构造函数名。
 */
function mapTypeName(typeName: string): string {
  switch (typeName.toLowerCase()) {
    case 'string':
      return 'String'
    case 'number':
      return 'Number'
    case 'boolean':
      return 'Boolean'
    case 'array':
      return 'Array'
    case 'object':
      return 'Object'
    default:
      return 'Object'
  }
}
