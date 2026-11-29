/**
 * runtime-injection 响应式运行时代码生成工具。
 */

/**
 * 生成完整响应式 runtime 代码。
 */
export function generateReactivityRuntimeCode(): string {
  return `
// ===== 响应式系统 =====

${generateRefRuntimeCode()}

${generateReactiveRuntimeCode()}

${generateComputedRuntimeCode()}
`
}

/**
 * 生成 ref runtime 代码。
 */
export function generateRefRuntimeCode(): string {
  return `
// 创建 ref (基于 Proxy 的实现)
function ref(value, context, name) {
  return createRefProxy(value, context, name, false);
}

function shallowRef(value, context, name) {
  return createRefProxy(value, context, name, true);
}

function isRefProxyTarget(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === null || (Object.getPrototypeOf(proto) === null && proto.constructor?.name === 'Object');
}

function createRefProxy(value, context, name, shallow) {
  const key = name || \`ref_\${Math.random().toString(36).substr(2, 9)}\`;

  const target = {
    _isRef: true,
    _key: key,
    _value: value,
    _context: context
  };

  let rawValue = value;
  function wrap(raw) {
    if (shallow || !isRefProxyTarget(raw)) return raw;
    const proxy = createReactiveDataProxy(raw, context, key, (source, path) =>
      target._value === proxy && path.reduce((parent, segment) => parent?.[segment], raw) === source,
      isRefProxyTarget
    );
    return proxy;
  }
  target._value = wrap(value);

  const refProxy = new Proxy(target, {
    get(target, prop) {
      if (prop === 'value') return target._value;
      if (prop === '_isRef' || prop === '_key') return target[prop];
      return target[prop];
    },
    set(target, prop, newValue) {
      if (prop === 'value') {
        const oldValue = target._value;
        if (!Object.is(newValue, rawValue) && !Object.is(newValue, oldValue)) {
          rawValue = newValue;
          target._value = wrap(newValue);
          if (target._context && typeof target._context.setData === 'function') {
            target._context.setData({ [target._key]: toNativeSetupData(newValue) });
          }
        }
        return true;
      }
      if (prop === '_isRef' || prop === '_key') {
        console.warn(\`尝试修改 ref 的只读属性: \${String(prop)}\`);
        return false;
      }
      target[prop] = newValue;
      return true;
    },
    has(target, prop) {
      return prop === 'value' || prop === '_isRef' || prop === '_key' || prop in target;
    },
    ownKeys(target) {
      return ['value', '_isRef', '_key'];
    },
    getOwnPropertyDescriptor(target, prop) {
      if (prop === 'value') {
        return {
          enumerable: true,
          configurable: true,
          writable: prop === 'value'
        };
      }
      if (prop === '_isRef' || prop === '_key') {
        return {
          enumerable: true,
          configurable: true,
          writable: false
        };
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    }
  });

  if (context && typeof context.setData === 'function') {
    context.setData({ [key]: toNativeSetupData(value) });
  }

  return refProxy;
}
`
}

/**
 * 生成 reactive runtime 代码。
 */
export function generateReactiveRuntimeCode(): string {
  return `
// 创建 reactive (优化的 Proxy 实现)
function createReactiveDataProxy(obj, context, key, isCurrent = () => true,
  canProxy = value => value && typeof value === 'object' && !(value instanceof Date)) {
  const proxyCache = new WeakMap();

  function createProxy(target, path = []) {
    if (!canProxy(target)) return target;

    if (proxyCache.has(target)) {
      return proxyCache.get(target);
    }

    const proxy = new Proxy(target, {
      get(target, prop) {
        const value = target[prop];
        if (typeof prop === 'string' && canProxy(value)) {
          return createProxy(value, [...path, prop]);
        }
        return value;
      },
      set(target, prop, newValue) {
        if (typeof prop === 'string') {
          const oldValue = target[prop];
          if (newValue !== oldValue) {
            target[prop] = newValue;
            if (context && typeof context.setData === 'function' && isCurrent(target, path)) {
              const fullPath = path.length > 0
                ? \`\${key}.\${[...path, prop].join('.')}\`
                : \`\${key}.\${prop}\`;
              context.setData({ [fullPath]: newValue });
            }
          }
        }
        return true;
      },
      deleteProperty(target, prop) {
        if (prop in target) {
          delete target[prop];
          if (context && typeof context.setData === 'function' && isCurrent(target, path)) {
            const fullPath = path.length > 0
              ? \`\${key}.\${[...path, prop].join('.')}\`
              : \`\${key}.\${prop}\`;
            context.setData({ [fullPath]: undefined });
          }
        }
        return Reflect.deleteProperty(target, prop);
      },
      ownKeys(target) {
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, prop) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
      }
    });

    proxyCache.set(target, proxy);
    return proxy;
  }

  return createProxy(obj);
}

function reactive(obj, context, name) {
  const key = name || \`reactive_\${Math.random().toString(36).substr(2, 9)}\`;
  const result = createReactiveDataProxy(obj, context, key);

  if (context && typeof context.setData === 'function') {
    context.setData({ [key]: toNativeSetupData(obj) });
  }

  return result;
}
`
}

/**
 * 生成 computed runtime 代码。
 */
export function generateComputedRuntimeCode(): string {
  return `
function isFreshShallowEqualComputedValue(previous, next) {
  if (previous === next || !previous || !next ||
      typeof previous !== 'object' || typeof next !== 'object') return false;
  if (Array.isArray(previous)) {
    if (!Array.isArray(next) || previous.length !== next.length) return false;
  } else {
    const previousProto = Object.getPrototypeOf(previous);
    const nextProto = Object.getPrototypeOf(next);
    if ((previousProto !== null && previousProto !== Object.prototype) ||
        (nextProto !== null && nextProto !== Object.prototype)) return false;
  }
  const keys = Object.keys(previous);
  return keys.length === Object.keys(next).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(next, key) && Object.is(previous[key], next[key])
  );
}

// 创建 computed (基于 Proxy 的实现)
function computed(getter, context, name) {
  const setter = context?.['_setComputed_' + name];
  const key = name || \`computed_\${Math.random().toString(36).substr(2, 9)}\`;
  let _value;
  let _dirty = true;
  let _computing = false; // 防止循环计算

  const target = {
    _isComputed: true,
    _key: key,
    _getter: getter,
    _dirty: _dirty,
    _computing: false,
    _context: context
  };

  const computedProxy = new Proxy(target, {
    get(target, prop) {
      if (prop === 'value') {
        if (target._computing) {
          console.error(\`检测到计算属性 \${target._key} 的循环依赖\`);
          return undefined;
        }

        if (target._dirty) {
          target._computing = true;
          try {
            const previous = _value;
            const next = target._getter.call(target._context);
            _value = isFreshShallowEqualComputedValue(previous, next) ? previous : next;
            target._dirty = false;

            const instance = target._context;
            const shouldPublish = (_value !== null && typeof _value === 'object') ||
              (!Object.is(previous, _value) && !Object.is(instance?.data?.[target._key], _value));
            if (instance && shouldPublish) {
              if (typeof instance._setComputedData === 'function') {
                instance._setComputedData({ [target._key]: _value });
              } else if (typeof instance.setData === 'function') {
                target._context.setData({ [target._key]: _value });
              }
            }
          } catch (error) {
            console.error(\`计算属性 \${target._key} 计算失败:\`, error);
            _value = undefined;
          } finally {
            target._computing = false;
          }
        }
        return _value;
      }
      if (prop === '_isComputed' || prop === '_key') return target[prop];
      return target[prop];
    },
    set(target, prop, newValue) {
      if (prop === 'value') {
        if (typeof setter === 'function') {
          setter.call(context, newValue);
          return true;
        }
        console.warn(\`计算属性 \${target._key} 的 value 是只读的\`);
        return false;
      }
      if (prop === '_isComputed' || prop === '_key') {
        console.warn(\`尝试修改 computed 的只读属性: \${String(prop)}\`);
        return false;
      }
      target[prop] = newValue;
      return true;
    },
    has(target, prop) {
      return prop === 'value' || prop === '_isComputed' || prop === '_key' || prop in target;
    },
    ownKeys(target) {
      return ['value', '_isComputed', '_key'];
    },
    getOwnPropertyDescriptor(target, prop) {
      if (prop === 'value') {
        return {
          enumerable: true,
          configurable: true,
          writable: typeof setter === 'function'
        };
      }
      if (prop === '_isComputed' || prop === '_key') {
        return {
          enumerable: true,
          configurable: true,
          writable: false
        };
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    }
  });

  return computedProxy;
}
`
}
