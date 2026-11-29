/**
 * Proxy-based ref/computed helpers for the mini-program reactivity runtime.
 */
import type { RuntimeInstance } from './runtime-instance.js'
import { logger } from '../utils/logger'
import {
  resolveComputedProxyValue,
  syncReactiveProxyContextData
} from './reactivity-proxy-internals.js'

/**
 * Runtime ref proxy surface.
 */
export type RuntimeRef<T> = { value: T; _isRef: true; _key: string }

/**
 * Runtime computed proxy surface.
 */
export type RuntimeComputed<T> = { readonly value: T | undefined; _isComputed: true; _key: string }

/**
 * Create a Proxy-backed ref and sync value changes to a mini-program context.
 */
export function createRefProxy<T>(value: T, context?: RuntimeInstance | undefined): RuntimeRef<T> {
  const key = `ref_${Math.random().toString(36).substr(2, 9)}`
  const target = {
    _isRef: true as const,
    _key: key,
    _value: value,
    _context: context
  }

  const refProxy = new Proxy(target, {
    get(target, prop: string | symbol): unknown {
      if (prop === 'value') {
        return target._value
      }
      if (prop === '_isRef' || prop === '_key') {
        return Reflect.get(target, prop)
      }
      return Reflect.get(target, prop)
    },

    set(target, prop: string | symbol, newValue: unknown): boolean {
      if (prop === 'value') {
        const oldValue = target._value
        if (newValue !== oldValue) {
          Reflect.set(target, '_value', newValue)

          if (target._context && typeof target._context.setData === 'function') {
            target._context.setData({ [target._key]: newValue })
          }
        }
        return true
      }

      if (prop === '_isRef' || prop === '_key') {
        logger.warn(`尝试修改 ref 的只读属性: ${String(prop)}`)
        return false
      }

      if (!Reflect.set(target, prop, newValue)) throw new TypeError(`无法设置响应式属性 ${String(prop)}`)
      return true
    },

    has(target, prop: string | symbol): boolean {
      return prop === 'value' || prop === '_isRef' || prop === '_key' || prop in target
    },

    ownKeys(): (string | symbol)[] {
      return ['value', '_isRef', '_key']
    },

    getOwnPropertyDescriptor(_target, prop: string | symbol) {
      if (prop === 'value' || prop === '_isRef' || prop === '_key') {
        return {
          enumerable: true,
          configurable: true,
          ...(prop === 'value' ? { writable: true } : { writable: false })
        }
      }
      return undefined
    }
  })

  if (context && typeof context.setData === 'function') {
    context.setData({ [key]: value })
  }

  return refProxy as typeof refProxy & RuntimeRef<T>
}

/**
 * Create a Proxy-backed computed ref and sync computed values to context.
 */
export function createComputedProxy<T>(getter: () => T, context?: RuntimeInstance | undefined): RuntimeComputed<T> {
  const key = `computed_${Math.random().toString(36).substr(2, 9)}`
  let value: T | undefined
  const target = {
    _isComputed: true as const,
    _key: key,
    _getter: getter,
    _context: context,
    _dirty: true,
    _computing: false
  }

  const computedProxy = new Proxy(target, {
    get(target, prop: string | symbol): unknown {
      if (prop === 'value') {
        return resolveComputedProxyValue(target, currentValue => {
          value = currentValue
        }, () => value)
      }

      if (prop === '_isComputed' || prop === '_key') {
        return Reflect.get(target, prop)
      }

      return Reflect.get(target, prop)
    },

    set(target, prop: string | symbol, newValue: unknown): boolean {
      if (prop === 'value') {
        logger.warn(`计算属性 ${target._key} 的 value 是只读的`)
        return false
      }

      if (prop === '_isComputed' || prop === '_key') {
        logger.warn(`尝试修改 computed 的只读属性: ${String(prop)}`)
        return false
      }

      if (prop === '_dirty') {
        if (!Reflect.set(target, prop, newValue)) throw new TypeError(`无法设置响应式属性 ${prop}`)
        return true
      }

      if (!Reflect.set(target, prop, newValue)) throw new TypeError(`无法设置响应式属性 ${String(prop)}`)
      return true
    },

    has(target, prop: string | symbol): boolean {
      return prop === 'value' || prop === '_isComputed' || prop === '_key' || prop in target
    },

    ownKeys(): (string | symbol)[] {
      return ['value', '_isComputed', '_key']
    },

    getOwnPropertyDescriptor(_target, prop: string | symbol) {
      if (prop === 'value') {
        return {
          enumerable: true,
          configurable: true,
          writable: false
        }
      }
      if (prop === '_isComputed' || prop === '_key') {
        return {
          enumerable: true,
          configurable: true,
          writable: false
        }
      }
      return undefined
    }
  })

  try {
    void Reflect.get(computedProxy, 'value')
  } catch (error) {
    logger.error(`计算属性 ${key} 初始计算失败:`, error)
  }

  return computedProxy as typeof computedProxy & RuntimeComputed<T>
}

/**
 * Create an optimized Proxy-backed reactive object and sync mutations to context.
 */
export function createReactiveProxy<T extends object>(target: T, context?: RuntimeInstance | undefined): T {
  const key = `reactive_${Math.random().toString(36).substr(2, 9)}`
  const proxyCache = new WeakMap<object, object>()

  function createProxy<Value extends object>(obj: Value, path: string[] = []): Value {
    const cached = proxyCache.get(obj)
    if (cached) return cached as Value

    if (!obj || typeof obj !== 'object') {
      return obj
    }

    const proxy = new Proxy(obj, {
      get(target, prop: string | symbol): unknown {
        const value: unknown = Reflect.get(target, prop)

        if (value && typeof value === 'object' && typeof prop === 'string') {
          return createProxy(value, [...path, prop])
        }

        return value
      },

      set(target, prop: string | symbol, newValue: unknown): boolean {
        if (typeof prop === 'string') {
          const oldValue: unknown = Reflect.get(target, prop)

          if (newValue !== oldValue) {
            if (!Reflect.set(target, prop, newValue)) throw new TypeError(`无法设置响应式属性 ${prop}`)
            syncReactiveProxyContextData(context, key, path, prop, newValue)
          }
        }

        return true
      },

      has(target, prop: string | symbol): boolean {
        return prop in target
      },

      ownKeys(target): (string | symbol)[] {
        return Reflect.ownKeys(target)
      },

      getOwnPropertyDescriptor(target, prop: string | symbol) {
        return Reflect.getOwnPropertyDescriptor(target, prop)
      },

      deleteProperty(target, prop: string | symbol): boolean {
        if (typeof prop === 'string') {
          const hadProperty = prop in target
          const result = Reflect.deleteProperty(target, prop)

          if (hadProperty && result) {
            syncReactiveProxyContextData(context, key, path, prop, undefined)
          }

          return result
        }
        return Reflect.deleteProperty(target, prop)
      }
    })

    proxyCache.set(obj, proxy)
    return proxy
  }

  const proxy = createProxy(target)

  if (context && typeof context.setData === 'function') {
    context.setData({ [key]: target })
  }

  return proxy
}
