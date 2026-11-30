import * as t from '@babel/types'
import { printNativeFunction } from './native-function-codegen.js'
import { getStaticPropertyKey } from './script-static-value.js'

type ComputedFunction = t.ArrowFunctionExpression | t.FunctionExpression

function readOptionFunction(property: t.ObjectProperty | t.ObjectMethod): ComputedFunction | undefined {
  if (t.isObjectMethod(property)) {
    if (property.kind !== 'method') return undefined
    return t.inherits(t.functionExpression(null, property.params, property.body, property.generator, property.async), property)
  }
  const value = property.value
  if (t.isArrowFunctionExpression(value) || t.isFunctionExpression(value)) return value
  return undefined
}

export function readNativeComputed(call: t.CallExpression, filename: string): {
  getter: string
  setter?: string
  warning?: string
} {
  const [arg] = call.arguments
  if (t.isArrowFunctionExpression(arg) || t.isFunctionExpression(arg)) {
    return { getter: printNativeFunction(arg, filename, true) }
  }
  if (t.isObjectExpression(arg)) {
    const options = new Map<string, ComputedFunction>()
    for (const property of arg.properties) {
      if (t.isSpreadElement(property)) break
      const key = getStaticPropertyKey(property)
      const fn = readOptionFunction(property)
      if (!key || (key !== 'get' && key !== 'set') || options.has(key) || !fn ||
          fn.async || (t.isFunctionExpression(fn) && fn.generator)) break
      options.set(key, fn)
    }
    const get = options.get('get')
    const set = options.get('set')
    if (get && set && options.size === arg.properties.length) {
      return { getter: printNativeFunction(get, filename, true), setter: printNativeFunction(set, filename) }
    }
  }
  return {
    getter: '() => null',
    warning: 'computed 仅支持内联 getter 或包含同步 get/set 函数的静态对象，已降级为 null'
  }
}
