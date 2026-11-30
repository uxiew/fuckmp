export const nativeCompositionRuntime = `
const rawObjects = new WeakSet();
const proxyTargets = new WeakMap();
const readonlyViews = [new WeakMap(), new WeakMap()];
const triggerVersions = new WeakMap();
const injectionDefaults = new WeakMap();
const providedFunctions = new Map();
let nextProviderId = 0;

const __fmpComposition = {
  markRaw(value) {
    if (value && typeof value === 'object') rawObjects.add(value);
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
  registerProvides(instance, methods) {
    const patch = {};
    for (const [key, method] of methods) {
      const token = 'fmpFunction_' + ++nextProviderId;
      const fn = instance[method];
      providedFunctions.set(token, fn.bind(instance));
      patch[key] = token;
    }
    instance.setData(patch);
  },
  unregisterProvides(instance, keys) {
    for (const key of keys) providedFunctions.delete(instance.data[key]);
  },
  readInject(instance, packet, key, variable, defaultValue, forData) {
    let value;
    if (packet && Object.prototype.hasOwnProperty.call(packet, key)) {
      value = packet.fmpFunctions?.[key] ? providedFunctions.get(packet[key]) : packet[key];
    } else {
      let defaults = injectionDefaults.get(instance);
      if (!defaults) injectionDefaults.set(instance, defaults = new Map());
      if (!defaults.has(variable)) {
        const getter = instance['_fmpDefault_' + variable];
        defaults.set(variable, typeof getter === 'function' ? getter.call(instance) : defaultValue);
      }
      value = defaults.get(variable);
    }
    return forData && typeof value === 'function' ? null : value;
  }
};
`
