export const nativeCompositionRuntime = `
const rawObjects = new WeakSet();
let hasMarkedRaw = false;
const proxyTargets = new WeakMap();
const readonlyViews = [new WeakMap(), new WeakMap()];
const readonlyValues = new WeakSet();
const triggerVersions = new WeakMap();
const injectionDefaults = new WeakMap();
let refreshInjectionDefault;
const providedFunctions = new Map();
const providerTokens = new Map();
const relationBehaviors = new Map();
const providerConsumers = new WeakMap();
const consumerLinks = new WeakMap();
const consumerProviders = new WeakMap();
const refreshingInjectConsumers = new Set();
const providedObjects = new WeakSet();
const componentExports = new WeakMap();
const exportedComponentInstances = new WeakMap();
const declaredPropsViews = new WeakMap();
let appProvider;
let nextProviderId = 0;

function getAppProvider() {
  if (typeof getApp === 'function') {
    try {
      const app = getApp({ allowDefault: false });
      if (app) return app;
    } catch {
      try {
        const app = getApp();
        if (app) return app;
      } catch {}
    }
  }
  return appProvider;
}

function hasProvidedKey(provider, key) {
  return !!(provider && Array.isArray(provider._fmpProvideKeys) && provider._fmpProvideKeys.includes(key));
}

function applyAppDataPatch(data, patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    const parts = Array.from(key.matchAll(/\\[(\\d+)\\]|\\.?([^.[\\]]+)/g), ([, index, property]) =>
      ({ key: index ?? property, indexed: index !== undefined }));
    if (!parts.length) continue;
    let parent = data;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i].key;
      if (!Object.prototype.hasOwnProperty.call(parent, part) || !parent[part] || typeof parent[part] !== 'object') {
        parent[part] = parts[i + 1].indexed ? [] : {};
      }
      parent = parent[part];
    }
    const field = parts[parts.length - 1].key;
    if (value === undefined && parts.length > 1) delete parent[field];
    else parent[field] = value === undefined ? null : value;
  }
}

function relationBehavior(key, role) {
  let pair = relationBehaviors.get(key);
  if (!pair) {
    const create = typeof Behavior === 'function' ? Behavior : definition => definition;
    pair = { provider: create({}), injector: create({}) };
    relationBehaviors.set(key, pair);
  }
  return pair[role];
}

function subscribeProvider(consumer, provider) {
  let consumers = providerConsumers.get(provider);
  if (!consumers) providerConsumers.set(provider, consumers = new Set());
  consumers.add(consumer);
  let providers = consumerProviders.get(consumer);
  if (!providers) consumerProviders.set(consumer, providers = new Set());
  providers.add(provider);
}

function unsubscribeProvider(consumer, provider) {
  providerConsumers.get(provider)?.delete(consumer);
  consumerProviders.get(consumer)?.delete(provider);
}

function refreshInjects(consumer) {
  if (consumer.__fmpInjectDetached || refreshingInjectConsumers.has(consumer)) return;
  refreshingInjectConsumers.add(consumer);
  try {
    if (consumer.__computedReady && typeof consumer._updateComputed === 'function') consumer._updateComputed(['fmpInject']);
    if (typeof consumer._queueWatchers === 'function') consumer._queueWatchers();
    if (providerConsumers.has(consumer)) __fmpComposition.notifyProvide(consumer);
  } finally {
    refreshingInjectConsumers.delete(consumer);
  }
}

function readProvided(provider, key, forWrite) {
  return typeof provider._fmpReadProvide === 'function' ? provider._fmpReadProvide(key, forWrite) : undefined;
}

function toInjectData(value) {
  if (typeof value === 'function') return null;
  if (!providedObjects.has(value)) return value;
  const data = {};
  for (const name of Object.keys(value)) {
    const member = value[name];
    if (typeof member === 'function') continue;
    data[name] = member && member._fmpProvidedRef ? { value: member.value } : member;
  }
  return data;
}

const __fmpComposition = {
  snapshotProps(instance, keys) {
    return Object.fromEntries(keys.map(key => [key, instance.properties?.[key]]));
  },
  projectProps(instance, keys) {
    let view = declaredPropsViews.get(instance);
    if (!view) {
      view = Object.defineProperties({}, Object.fromEntries(keys.map(key => [key, {
        enumerable: true,
        get: () => instance.properties?.[key]
      }])));
      declaredPropsViews.set(instance, view);
    }
    return view;
  },
  exportComponent(instance, bindings, filename) {
    if (componentExports.has(instance)) return componentExports.get(instance);
    const exposed = {};
    const methods = new Map();
    for (const [key, name, model] of bindings) {
      Object.defineProperty(exposed, key, {
        configurable: true,
        enumerable: true,
        get() {
          if (model) return instance.data?.[name];
          const value = instance[name];
          if (typeof value === 'function') {
            if (!methods.has(name)) methods.set(name, value.bind(instance));
            return methods.get(name);
          }
          return value === undefined ? instance.data?.[name] : __fmpComposition.unref(value);
        },
        set(next) {
          if (model) {
            instance.setData({ [name]: next });
            instance._updateComputed();
            instance.triggerEvent('update:' + name, next);
            return;
          }
          const value = instance[name];
          if (__fmpComposition.isReadonly(value) || value?._isComputed && value._fmpReadonly) {
            console.warn(filename + ': 父组件不能写入 defineExpose 公开的只读属性 ' + key + '；请更新父级 prop，或调用组件公开的更新方法。');
            return;
          }
          if (__fmpComposition.isRef(value)) Reflect.set(value, 'value', next);
        }
      });
    }
    componentExports.set(instance, exposed);
    exportedComponentInstances.set(exposed, instance);
    return exposed;
  },
  ref(value) {
    return __fmpComposition.isRef(value) ? value : ref(value);
  },
  shallowRef(value) {
    return __fmpComposition.isRef(value) ? value : shallowRef(value);
  },
  reactive(value) {
    return proxyTargets.has(value) ? value : createReactiveDataProxy(
      value, undefined, undefined, undefined, isRefProxyTarget, refreshInjectionDefault
    );
  },
  computed(options) {
    const getter = typeof options === 'function' ? options : options.get;
    const setter = typeof options === 'function' ? undefined : options.set;
    const result = Object.defineProperty({ _isComputed: true }, 'value', {
      enumerable: true,
      get: () => getter(),
      set: next => setter ? setter(next) : __fmpComposition.warnReadonly('computed')
    });
    if (!setter) readonlyValues.add(result);
    return result;
  },
  toRef(value, key, defaultValue) {
    if (arguments.length > 1 && value && typeof value === 'object') {
      const existing = value[key];
      if (__fmpComposition.isRef(existing)) return existing;
      return Object.defineProperty({ _isRef: true }, 'value', {
        enumerable: true,
        get: () => value[key] === undefined ? defaultValue : value[key],
        set: next => { value[key] = next; }
      });
    }
    if (typeof value === 'function') return __fmpComposition.computed(value);
    return __fmpComposition.ref(value);
  },
  toRefs(value) {
    const keys = Object.keys(value);
    const refs = Object.fromEntries(keys.map(key => [key, __fmpComposition.toRef(value, key)]));
    return Array.isArray(value) ? Object.assign(new Array(value.length), refs) : refs;
  },
  shallowReadonly(value) {
    return __fmpComposition.readonly(value, true);
  },
  markRaw(value) {
    if (value && typeof value === 'object') {
      rawObjects.add(value);
      hasMarkedRaw = true;
    }
    return value;
  },
  toRaw(value) {
    while (proxyTargets.has(value)) value = proxyTargets.get(value);
    return value;
  },
  unref(value) {
    return __fmpComposition.isRef(value) ? value.value : value;
  },
  toValue(value) {
    return typeof value === 'function' ? value() : __fmpComposition.unref(value);
  },
  isRef(value) {
    return !!(value && (value._isRef || value._isComputed));
  },
  isReadonly(value) {
    return readonlyValues.has(value);
  },
  readonly(value, shallow) {
    const raw = __fmpComposition.toRaw(value);
    if (!raw || typeof raw !== 'object' || rawObjects.has(raw)) return value;
    const proto = Object.getPrototypeOf(raw);
    if (!Array.isArray(raw) && proto !== null && proto.constructor?.name !== 'Object') return value;
    const cache = readonlyViews[shallow ? 1 : 0];
    if (cache.has(value)) return cache.get(value);
    const reject = (_, key) => {
      console.warn('不能写入只读属性: ' + String(key));
      return true;
    };
    const proxy = new Proxy(value, {
      get(target, key) {
        const member = target[key];
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        if (shallow || (descriptor && !descriptor.configurable && !descriptor.writable)) return member;
        return __fmpComposition.readonly(member, false);
      },
      set: reject,
      deleteProperty: reject
    });
    cache.set(value, proxy);
    proxyTargets.set(proxy, value);
    readonlyValues.add(proxy);
    return proxy;
  },
  warnReadonly(name) {
    console.warn('不能写入只读绑定: ' + name);
  },
  triggerRef(value) {
    if (!value?._isRef || typeof value._context?.setData !== 'function') return;
    triggerVersions.set(value, (triggerVersions.get(value) || 0) + 1);
    value._context.setData({ [value._key]: toNativeSetupData(value.value) });
  },
  triggerVersion(value) {
    return triggerVersions.get(value) || 0;
  },
  registerAppProvider(app) {
    appProvider = app;
    if (typeof app.data === 'function') app.data = app.data();
    else if (!app.data || typeof app.data !== 'object') app.data = {};
    if (typeof app._updateComputed === 'function') {
      if (typeof app.setData !== 'function') {
        app.setData = function(patch, callback) {
          applyAppDataPatch(app.data, patch);
          if (typeof callback === 'function') callback();
        };
      }
      initializeNativeData(app);
      const writeComputed = app._setComputedData;
      app._setComputedData = function(patch) {
        writeComputed.call(this, patch);
        __fmpComposition.notifyProvide(app);
      };
    }
    if (typeof app.setData === 'function') {
      const write = app.setData;
      app.setData = function() {
        const result = write.apply(this, arguments);
        __fmpComposition.notifyProvide(app);
        return result;
      };
    } else {
      app.setData = function(patch, callback) {
        applyAppDataPatch(app.data, patch);
        __fmpComposition.notifyProvide(app);
        if (typeof callback === 'function') callback();
      };
    }
  },
  registerProvides(instance, methods) {
    const patch = {};
    for (const [key, method] of methods) {
      const token = 'fmpFunction_' + ++nextProviderId;
      const fn = instance[method];
      providedFunctions.set(token, fn.bind(instance));
      patch[key] = token;
    }
    if (typeof instance.setData === 'function') instance.setData(patch);
    else applyAppDataPatch(instance.data || (instance.data = {}), patch);
  },
  unregisterProvides(instance, keys) {
    for (const key of keys) {
      providedFunctions.delete(instance.data[key]);
      providerTokens.delete(instance.data[key]);
    }
  },
  registerProviderTokens(instance, keys) {
    const patch = {};
    for (const key of keys) {
      const token = 'fmpProvider_' + ++nextProviderId;
      providerTokens.set(token, instance);
      patch[key] = token;
    }
    if (typeof instance.setData === 'function') instance.setData(patch);
    else applyAppDataPatch(instance.data || (instance.data = {}), patch);
  },
  providedRef(instance, name) {
    return Object.defineProperty({ _isRef: true, _fmpProvidedRef: true }, 'value', {
      enumerable: true,
      get: () => instance.data?.[name],
      set: () => __fmpComposition.warnReadonly('inject')
    });
  },
  readReactiveProvide(instance, name, forWrite) {
    const value = instance[name];
    if (forWrite && __fmpComposition.isRef(value)) return value;
    const data = instance.data?.[name];
    if (!data || typeof data !== 'object') return data;
    return proxyTargets.has(value) || value?._isRef ? __fmpComposition.unref(value) : data;
  },
  providedObject(members) {
    providedObjects.add(members);
    return Object.freeze(members);
  },
  installProvideRelations(config) {
    const provides = config._fmpProvideKeys || [];
    const injects = config._fmpInjectKeys || [];
    if (!provides.length && !injects.length) return;
    const behaviors = config.behaviors || (config.behaviors = []);
    const relations = config.relations || (config.relations = {});
    for (const key of provides) {
      behaviors.push(relationBehavior(key, 'provider'));
      relations['fmp-provide-' + key] = { type: 'descendant', target: relationBehavior(key, 'injector') };
    }
    for (const key of injects) {
      behaviors.push(relationBehavior(key, 'injector'));
      relations['fmp-inject-' + key] = {
        type: 'ancestor',
        target: relationBehavior(key, 'provider'),
        linked(target) { __fmpComposition.linkProvider(this, key, target); },
        unlinked(target) { __fmpComposition.unlinkProvider(this, key, target); }
      };
    }
    if (provides.length) {
      const observers = config.observers || (config.observers = {});
      const original = observers['**'];
      observers['**'] = function() {
        if (original) original.apply(this, arguments);
        __fmpComposition.notifyProvide(this);
      };
    }
  },
  linkProvider(consumer, key, provider) {
    let links = consumerLinks.get(consumer);
    if (!links) consumerLinks.set(consumer, links = new Map());
    links.set(key, provider);
    consumer.__fmpInjectDetached = false;
    subscribeProvider(consumer, provider);
    refreshInjects(consumer);
  },
  unlinkProvider(consumer, key, provider) {
    const links = consumerLinks.get(consumer);
    if (!links || links.get(key) !== provider) return;
    links.delete(key);
    if (!Array.from(links.values()).includes(provider)) unsubscribeProvider(consumer, provider);
    refreshInjects(consumer);
  },
  releaseInjects(consumer) {
    consumer.__fmpInjectDetached = true;
    for (const provider of Array.from(consumerProviders.get(consumer) || [])) unsubscribeProvider(consumer, provider);
    consumerLinks.delete(consumer);
  },
  releaseProvider(provider) {
    providerConsumers.delete(provider);
  },
  notifyProvide(provider) {
    const consumers = providerConsumers.get(provider);
    if (!consumers) return;
    for (const consumer of Array.from(consumers)) refreshInjects(consumer);
  },
  readInject(instance, packet, key, variable, defaultValue, forData, valueAccess, forWrite, writeSite) {
    let value;
    let provider = consumerLinks.get(instance)?.get(key);
    const mark = packet?.fmpFunctions?.[key];
    const inPacket = packet && Object.prototype.hasOwnProperty.call(packet, key);
    if (!provider && inPacket && mark === 'o') {
      provider = providerTokens.get(packet[key]);
      if (provider && !instance.__fmpInjectDetached) subscribeProvider(instance, provider);
    }
    let found = true;
    let live = false;
    if (provider) {
      live = true;
      value = readProvided(provider, key, forWrite);
    } else if (inPacket && mark !== 'o' && (!mark || mark === 'r' || mark === 's' || providedFunctions.has(packet[key]))) {
      if (mark === 'r' || mark === 's') {
        value = __fmpComposition.readonly({ _isRef: true, value: packet[key] }, mark === 's');
      } else {
        value = mark ? providedFunctions.get(packet[key]) : packet[key];
      }
    } else {
      const app = getAppProvider();
      if (hasProvidedKey(app, key)) {
        live = true;
        if (!instance.__fmpInjectDetached) subscribeProvider(instance, app);
        value = readProvided(app, key, forWrite);
      } else {
        found = false;
      }
    }
    if (!found) {
      let defaults = injectionDefaults.get(instance);
      if (!defaults) injectionDefaults.set(instance, defaults = new Map());
      if (!defaults.has(variable)) {
        const getter = instance['_fmpDefault_' + variable];
        const previous = refreshInjectionDefault;
        refreshInjectionDefault = () => { if (defaults.has(variable)) refreshInjects(instance); };
        try {
          defaults.set(variable, typeof getter === 'function' ? getter.call(instance) : defaultValue);
        } finally {
          refreshInjectionDefault = previous;
        }
      }
      value = defaults.get(variable);
    }
    if (forWrite) {
      if (live && __fmpComposition.isRef(value)) return value;
      return new Proxy({ value: __fmpComposition.unref(value) }, {
        set() {
          console.warn(writeSite + ': 仅提供方的实时 ref 支持写入 .value；请改用提供方的更新函数');
          return true;
        }
      });
    }
    if (valueAccess && (providedObjects.has(value) ||
      (!found && value && typeof value === 'object' && !__fmpComposition.isRef(value)))) value = value.value;
    else if (valueAccess || forData) value = __fmpComposition.unref(value);
    return forData ? toInjectData(value) : value;
  }
};
`
