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

function initializeCustomRef(instance, name, factory) {
  const dependency = { version: 0 };
  const track = () => {
    nativeWatcherRead(dependency, 'version', dependency.version);
    if (nativeWatcherReads) nativeWatcherReads.custom.add(dependency);
  };
  const publish = () => {
    const previousReads = nativeWatcherReads;
    nativeWatcherReads = undefined;
    let value;
    try {
      value = accessors.get();
    } finally {
      nativeWatcherReads = previousReads;
    }
    instance.setData?.({ [name]: toNativeSetupData(value) });
  };
  let accessors;
  const trigger = () => {
    dependency.version++;
    if (accessors) publish();
  };
  accessors = factory.call(instance, track, trigger);
  instance[name] = new Proxy({ _isRef: true, _key: name }, {
    get(target, key) {
      if (key !== 'value') return Reflect.get(target, key);
      if (nativeWatcherReads) nativeWatcherReads.readCustom = true;
      return accessors.get();
    },
    set(target, key, value) {
      if (key !== 'value') return Reflect.set(target, key, value);
      accessors.set(value);
      return true;
    }
  });
  publish();
}

function isRefProxyTarget(value) {
  if (!value || typeof value !== 'object' || rawObjects.has(value)) return false;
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
  let setupRefs;
  function wrap(raw) {
    if (shallow || !isRefProxyTarget(raw)) return raw;
    const graph = setupProxyGraphs.get(raw);
    if (context && graph?.instance === context) {
      setupRefs = graph.refs;
      setupRefs.set(key, proxyTargets.get(raw));
      return raw;
    }
    const proxy = createReactiveDataProxy(raw, context, key, () => target._value === proxy, isRefProxyTarget);
    return proxy;
  }
  target._value = wrap(value);

  const refProxy = new Proxy(target, {
    get(target, prop) {
      if (prop === 'value') {
        nativeWatcherRead(target, '_value', target._value);
        return target._value;
      }
      if (prop === '_isRef' || prop === '_key') return target[prop];
      return target[prop];
    },
    set(target, prop, newValue) {
      if (prop === 'value') {
        const oldValue = target._value;
        if (!Object.is(newValue, rawValue) && !Object.is(newValue, oldValue)) {
          setupRefs?.delete(key);
          setupRefs = undefined;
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
    nativeDataBatches.get(context)?.setupSources.set(key, () => target._value);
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
const reactiveArrayMutators = new Set([
  'push', 'pop', 'splice', 'sort', 'reverse', 'shift', 'unshift', 'fill', 'copyWithin'
]);

function createReactiveDataProxy(obj, context, key, isCurrent = () => true,
  canProxy = value => value && typeof value === 'object' && !(value instanceof Date), publishGraphMutation, registerProxy, shallow) {
  const proxyCache = new WeakMap();
  const rawValues = new WeakMap();

  function createProxy(target, getPath = () => []) {
    if (!canProxy(target) || rawObjects.has(target)) return target;

    if (proxyCache.has(target)) {
      return proxyCache.get(target);
    }

    const array = Array.isArray(target);
    const pathSegment = prop => array && /^(0|[1-9]\\d*)$/.test(prop) && Number(prop) < 4294967295
      ? Number(prop) : prop;
    const mutations = new Map();
    let mutationDepth = 0;
    let arrayChanged = false;
    function publish(prop, value) {
      if (!isCurrent()) return;
      if (publishGraphMutation) {
        publishGraphMutation(target, prop);
        return;
      }
      if (typeof context?.setData !== 'function') return;
      const path = getPath();
      if (!path) return;
      const segments = prop === undefined ? path : [...path, pathSegment(prop)];
      const nativePath = segments.reduce((prefix, segment) =>
        typeof segment === 'number' ? prefix + '[' + segment + ']' : prefix + '.' + segment, key);
      context.setData({ [nativePath]: toNativeSetupData(value) });
    }
    function publishMutation(prop, value) {
      if (mutationDepth) arrayChanged = true;
      else if (prop === undefined || value === undefined || (array && prop === 'length')) publish(undefined, target);
      else publish(prop, value);
    }

    const proxy = new Proxy(target, {
      get(target, prop) {
        const value = target[prop];
        nativeWatcherRead(target, prop, value);
        if (array && reactiveArrayMutators.has(prop) && typeof value === 'function') {
          const previous = mutations.get(prop);
          if (previous?.method === value) return previous.wrapper;
          const wrapper = function() {
            if (this !== proxy) return Reflect.apply(value, this, arguments);
            mutationDepth++;
            try {
              return Reflect.apply(value, proxy, arguments);
            } finally {
              if (--mutationDepth === 0 && arrayChanged) {
                arrayChanged = false;
                publish(undefined, target);
              }
            }
          };
          mutations.set(prop, { method: value, wrapper });
          return wrapper;
        }
        if (!shallow && typeof prop === 'string' && canProxy(value)) {
          if (rawValues.has(value)) return value;
          return createProxy(value, () => {
            const path = getPath();
            if (!path) return null;
            const segment = pathSegment(prop);
            if (target[prop] === value) return [...path, segment];
            if (typeof segment !== 'number') return null;
            const index = Array.prototype.indexOf.call(target, value);
            return index === -1 ? null : [...path, index];
          });
        }
        return value;
      },
      set(target, prop, newValue) {
        if (typeof prop !== 'string') return true;
        const oldValue = target[prop];
        const existed = Object.prototype.hasOwnProperty.call(target, prop);
        const rawValue = rawValues.get(newValue) ?? newValue;
        if (!Reflect.set(target, prop, rawValue)) return false;
        if (!existed && nativeHasOwn(target, prop)) {
          nativeShapeVersions.set(target, (nativeShapeVersions.get(target) || 0) + 1);
        }
        if (!existed || !Object.is(target[prop], oldValue)) {
          publishMutation(prop, target[prop]);
        }
        return true;
      },
      deleteProperty(target, prop) {
        const existed = Object.prototype.hasOwnProperty.call(target, prop);
        if (!Reflect.deleteProperty(target, prop)) return false;
        if (existed && typeof prop === 'string') {
          nativeShapeVersions.set(target, (nativeShapeVersions.get(target) || 0) + 1);
          publishMutation(undefined, target);
        }
        return true;
      },
      ownKeys(target) {
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, prop) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
      }
    });

    proxyCache.set(target, proxy);
    rawValues.set(proxy, target);
    proxyTargets.set(proxy, target);
    registerProxy?.(proxy);
    return proxy;
  }

  return createProxy(obj);
}

function reactive(obj, context, name) {
  return createNativeReactive(obj, context, name, false);
}

function shallowReactive(obj, context, name) {
  return createNativeReactive(obj, context, name, true);
}

function createNativeReactive(obj, context, name, shallow) {
  const key = name || \`reactive_\${Math.random().toString(36).substr(2, 9)}\`;
  const result = createReactiveDataProxy(obj, context, key, undefined, undefined, undefined, undefined, shallow);

  if (context && typeof context.setData === 'function') {
    nativeDataBatches.get(context)?.setupSources.set(key, () => obj);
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
  nativeDataBatches.get(context)?.setupSources.set(key, () => _value);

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
        nativeWatcherRead(computedProxy, 'value', _value);
        return _value;
      }
      if (prop === '_isComputed' || prop === '_key') return target[prop];
      if (prop === '_fmpReadonly') return typeof setter !== 'function';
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
