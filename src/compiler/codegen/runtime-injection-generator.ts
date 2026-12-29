/**
 * 运行时注入代码生成器。
 *
 * 负责生成 `runtime-injection.js` 的自包含运行时与注入层，避免主
 * `CodeGenerator` 同时承担小程序文件包装和 runtime 模板维护职责。
 */

import type { BundleResult } from '../runtime-bundler'
import type { RuntimeInjectionConfig, Vue3FeatureUsage } from '../runtime-injector'
import { buildRuntimeConfig, buildSelfContainedRuntimeCode } from './runtime-injection-utils.js'
import { nativeWatcherRuntime } from './native-watcher-runtime.js'
import { nativeDataRuntime } from './native-data-runtime.js'
import { nativeStructuralRuntime } from './native-structural-runtime.js'
import { nativeCompositionRuntime } from './native-composition-runtime.js'

/**
 * 生成 runtime 注入文件内容。
 */
export class RuntimeInjectionGenerator {
  constructor(private readonly config: RuntimeInjectionConfig) {}

  /**
   * 生成运行时注入代码
   */
  generateRuntimeInjectionCode(
    bundleResult: BundleResult,
    featureUsage: Vue3FeatureUsage,
    fileHeader: string,
    hasNativeWatchers = false
  ): string {
    // 根据检测到的特性使用情况生成运行时配置
    const runtimeConfig = JSON.stringify(
      buildRuntimeConfig(this.config, bundleResult, featureUsage),
      null,
      2
    )

    return `${fileHeader}

// ===== 自包含运行时库 =====
${nativeCompositionRuntime}
${this.generateSelfContainedRuntime(featureUsage)}

// ===== 运行时注入层 =====

// 运行时配置
const RUNTIME_CONFIG = ${runtimeConfig};

// 运行时实例
let runtimeInstance = null;
let isInitialized = false;

/**
 * 初始化运行时库
 */
function initVue3Runtime(customConfig = {}) {
  if (isInitialized) {
    return runtimeInstance;
  }

  try {
    const config = { ...RUNTIME_CONFIG, ...customConfig };

    // 使用打包的运行时库创建实例
    runtimeInstance = Vue3MiniRuntime.createRuntime(config);

    // 同步初始化运行时
    runtimeInstance.initializeSync();

    isInitialized = true;

    if (config.debug) {
      console.log('[Vue3Runtime] 运行时库初始化成功', {
        version: config.version,
        modules: config.modules || [],
        features: Object.keys(config.features || {}).filter(key =>
          Object.values(config.features[key] || {}).some(Boolean)
        )
      });
    }

    return runtimeInstance;
  } catch (error) {
    console.error('[Vue3Runtime] 运行时库初始化失败:', error);
    throw error;
  }
}

/**
 * 获取运行时实例
 */
function getRuntime() {
  if (!isInitialized) {
    throw new Error('运行时库尚未初始化，请先调用 initVue3Runtime()');
  }
  return runtimeInstance;
}

${nativeDataRuntime}
${nativeStructuralRuntime}

function toNativeSetupData(value, parents = new WeakSet(), preserveDates = false, onCycle) {
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value && typeof value === 'object') {
    if (nativeIsDate(value)) {
      const date = new Date(Date.prototype.getTime.call(value));
      return preserveDates ? date : date.toJSON();
    }
    if (parents.has(value)) {
      onCycle?.();
      return undefined;
    }
    parents.add(value);
    const data = Array.isArray(value) ? Array.from(value, entry => toNativeSetupData(entry, parents, preserveDates, onCycle) ?? null) :
      Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
        const projected = toNativeSetupData(entry, parents, preserveDates, onCycle);
        return projected === undefined ? [] : [[key, projected]];
      }));
    parents.delete(value);
    return data;
  }
  return value;
}

const sharedSetupState = new Map();
const sharedSetupSubscriptions = new WeakMap();

function attachSharedSetupState(instance, variable, value) {
  const { name, type, sharedKey } = variable;
  let state = sharedSetupState.get(sharedKey);
  if (!state) {
    const subscribers = new Map();
    const context = {
      setData() {
        for (const [subscriber, names] of subscribers) {
          for (const alias of names) {
            subscriber.setData?.({ [alias]: toNativeSetupData(read()) });
          }
        }
      }
    };
    const binding = type === 'ref' ? ref(value, context, 'shared') : reactive(value, context, 'shared');
    function read() { return type === 'ref' ? binding.value : binding; }
    state = { binding, read, subscribers };
    sharedSetupState.set(sharedKey, state);
  }
  let names = state.subscribers.get(instance);
  if (!names) state.subscribers.set(instance, names = new Set());
  names.add(name);
  let subscriptions = sharedSetupSubscriptions.get(instance);
  if (!subscriptions) sharedSetupSubscriptions.set(instance, subscriptions = new Set());
  subscriptions.add(state);
  instance[name] = type === 'ref' ? new Proxy(state.binding, {
    get(target, key) { return key === '_key' ? name : Reflect.get(target, key); }
  }) : state.binding;
  nativeDataBatches.get(instance)?.setupSources.set(name, state.read);
  instance.setData?.({ [name]: toNativeSetupData(state.read()) });
}

function releaseSharedSetupState(instance) {
  for (const state of sharedSetupSubscriptions.get(instance) || []) state.subscribers.delete(instance);
  sharedSetupSubscriptions.delete(instance);
}

const setupProxyGraphs = new WeakMap();

function createSetupData(instance) {
  const bindings = Object.create(null);
  const refs = new Map();
  const graph = { instance, refs };
  function publish(entries) {
    if (entries.length) instance.setData(Object.fromEntries(nativeDataBatches.has(instance) ? entries :
      entries.map(([name, value]) => [name, toNativeSetupData(value)])));
  }
  return createReactiveDataProxy(bindings, instance, '', undefined, isRefProxyTarget, (target, prop) => {
    if (target === bindings) {
      publish([[prop, bindings[prop]]]);
      return;
    }
    function contains(value, seen) {
      if (setupProxyGraphs.get(value) === graph) value = proxyTargets.get(value);
      if (value === target) return true;
      if (!isRefProxyTarget(value) || seen.has(value)) return false;
      seen.add(value);
      return Object.values(value).some(child => contains(child, seen));
    }
    publish([...Object.entries(bindings), ...refs].filter(([, value]) => contains(value, new WeakSet())));
  }, proxy => setupProxyGraphs.set(proxy, graph));
}

function initializeSetupVariables(instance, variables) {
  instance._nextTick ||= nativeNextTick;
  for (const variable of variables || []) {
    const { name, type, initialize } = variable;
    if (type === 'templateRef') {
      instance[name] = shallowRef(null, undefined, name);
      continue;
    }
    const value = initialize ? initialize.call(instance) : variable.initialValue;
    if (variable.customRef) {
      initializeCustomRef(instance, name, value);
      continue;
    }
    if (type === 'writableData') {
      const setup = instance._fmpWritableSetup ||= createSetupData(instance);
      nativeDataBatches.get(instance)?.setupSources.set(name, () => proxyTargets.get(setup)[name]);
      setup[name] = initialize ? value : toNativeSetupData(value);
      continue;
    }
    if (variable.sharedKey) {
      attachSharedSetupState(instance, variable, value);
      continue;
    }
    if (type === 'computed') {
      instance[name] = computed(value, instance, name);
      continue;
    }

    if (initialize) {
      const dataValue = toNativeSetupData(value);
      if (dataValue !== undefined) {
        if (typeof instance.setData !== 'function') (instance.data || (instance.data = {}))[name] = dataValue;
        else if (type === 'data') instance.setData({ [name]: dataValue });
      }
    }

    if (type === 'ref') {
      const createRef = variable.shallowRef ? shallowRef : ref;
      instance[name] = createRef(initialize ? value : instance.data?.[name] ?? value, instance, name);
    } else if (type === 'reactive') {
      const createReactive = variable.shallowReactive ? shallowReactive : reactive;
      instance[name] = createReactive(initialize ? value : instance.data?.[name] ?? value, instance, name);
    } else if (rawObjects.has(value)) {
      nativeDataBatches.get(instance)?.setupSources.set(name, () => value);
      Object.defineProperty(instance, name, {
        configurable: true, enumerable: true,
        get: () => {
          nativeWatcherRead(undefined, undefined, value);
          return value;
        }
      });
    } else {
      instance[name] = value;
      if (type === 'data' && value && typeof value === 'object') {
        nativeDataBatches.get(instance)?.setupSources.set(name, () => instance[name]);
      }
    }
  }
}

${hasNativeWatchers ? nativeWatcherRuntime : ''}

/**
 * 创建页面
 */
function decodeScalarRouteQuery(options) {
  let decoded = options;
  for (const [key, value] of Object.entries(options)) {
    if (typeof value !== 'string' || !value.includes('%')) continue;
    try {
      const text = decodeURIComponent(value);
      if (text !== value) {
        if (decoded === options) decoded = { ...options };
        decoded[key] = text;
      }
    } catch {}
  }
  return decoded;
}

function decodeRouteQuery(options) {
  if (!options || typeof options !== 'object') return options;
  if (typeof options.__fmpRouteQuery !== 'string') return decodeScalarRouteQuery(options);
  for (const decode of [value => value, decodeURIComponent]) {
    try {
      const query = JSON.parse(decode(options.__fmpRouteQuery));
      if (query && typeof query === 'object' && !Array.isArray(query)) {
        const { __fmpRouteQuery: _envelope, ...extra } = options;
        return { ...decodeScalarRouteQuery(extra), ...query };
      }
    } catch {}
  }
  return decodeScalarRouteQuery(options);
}

function wrapProviderDataWrites(instance) {
  for (const name of ['setData', '_setComputedData']) {
    const write = instance[name];
    if (typeof write !== 'function') continue;
    instance[name] = function() {
      const result = write.apply(this, arguments);
      __fmpComposition.notifyProvide(instance);
      return result;
    };
  }
}

function createPage(pageConfig) {
  const { _reactiveVariables: setup, _fmpTemplateRefs: templateRefs, ...options } = pageConfig;
  pageConfig = options;
  ${hasNativeWatchers ? 'attachNativeWatchers(pageConfig);' : ''}
  const originalOnLoad = pageConfig.onLoad || function() {};
  pageConfig.onLoad = function(...args) {
    if (args.length) this.options = args[0] = decodeRouteQuery(args[0]);
    initializeNativeData(this);
    initializeSetupVariables(this, setup);
    initializeNativeTemplateRefs(this, templateRefs, true);
    this._fmpPrimeInject?.();
    this.__computedReady = !!setup?.some(variable => variable.type === 'computed');
    if (pageConfig._fmpProvideKeys?.length) wrapProviderDataWrites(this);
    originalOnLoad.apply(this, args);
    if (this.__computedReady) this._updateComputed();
  };
  pageConfig._nextTick = nativeNextTick;
  if (templateRefs?.length) {
    const originalOnReady = pageConfig.onReady;
    pageConfig.onReady = function() {
      return mountWithNativeTemplateRefs(this, originalOnReady, arguments);
    };
  }
  if (templateRefs?.some(entry => entry.deferred)) pageConfig._fmpDeferredRefReady = nativeDeferredRefReady;
  const originalOnUnload = pageConfig.onUnload;
  pageConfig.onUnload = function() {
    try {
      return originalOnUnload?.apply(this, arguments);
    } finally {
      __fmpComposition.releaseInjects(this);
      __fmpComposition.releaseProvider(this);
      releaseSharedSetupState(this);
      disposeNativeData(this);
    }
  };

  return pageConfig;
}

const nativeMounts = new WeakMap();

function trackNativeMount(instance) {
  const state = { instance, waiting: 0, parent: null, ready: null };
  // Native ready can arrive parent first. Wait for already attached Vue descendants.
  for (let owner = instance.selectOwnerComponent?.(); owner; owner = owner.selectOwnerComponent?.()) {
    const parent = nativeMounts.get(owner);
    if (parent) {
      parent.waiting++;
      state.parent = parent;
      break;
    }
  }
  nativeMounts.set(instance, state);
}

function runNativeMount(state) {
  if (state.ready && !state.waiting && nativeMounts.get(state.instance) === state) {
    finishNativeMount(state, state.ready);
  }
}

function finishNativeMount(state, callback) {
  nativeMounts.delete(state.instance);
  try {
    callback?.();
  } finally {
    const { parent } = state;
    if (parent && --parent.waiting === 0 && parent.ready) {
      if (callback) runNativeMount(parent);
      // During teardown the parent may receive detached later in this same turn.
      else Promise.resolve().then(() => runNativeMount(parent));
    }
  }
}

/**
 * 创建组件
 */
function createComponent(componentConfig) {
  const { _fmpTemplateRefs: templateRefs, ...options } = componentConfig;
  componentConfig = options;
  ${hasNativeWatchers ? 'attachNativeWatchers(componentConfig.methods);' : ''}
  __fmpComposition.installProvideRelations(componentConfig);
  const lifetimes = componentConfig.lifetimes || (componentConfig.lifetimes = {});
  const originalAttached = lifetimes.attached || componentConfig.attached || function() {};
  const originalReady = lifetimes.ready;
  lifetimes.attached = function() {
    initializeNativeData(this);
    initializeSetupVariables(this, componentConfig._reactiveVariables);
    initializeNativeTemplateRefs(this, templateRefs, false);
    this._fmpPrimeInject?.();
    this.__computedReady = !!componentConfig._reactiveVariables?.some(variable => variable.type === 'computed');
    if (componentConfig._fmpProvideKeys?.length) wrapProviderDataWrites(this);
    originalAttached.apply(this, arguments);
    if (this.__computedReady) this._updateComputed();
    if (originalReady) trackNativeMount(this);
  };
  if (originalReady) lifetimes.ready = function(...args) {
    const state = nativeMounts.get(this);
    if (!state) return;
    state.ready = () => originalReady.apply(this, args);
    runNativeMount(state);
  };
  (componentConfig.methods || (componentConfig.methods = {}))._nextTick = nativeNextTick;
  if (templateRefs?.length) {
    const originalReady = lifetimes.ready || componentConfig.ready;
    lifetimes.ready = function() {
      return mountWithNativeTemplateRefs(this, originalReady, arguments);
    };
  }
  if (templateRefs?.some(entry => entry.deferred)) componentConfig.methods._fmpDeferredRefReady = nativeDeferredRefReady;
  const mounted = lifetimes.ready || componentConfig.ready;
  lifetimes.ready = function() {
    ${hasNativeWatchers ? 'this.__watchersReady = true;' : ''}
    try {
      return mounted?.apply(this, arguments);
    } finally {
      notifyNativeDeferredRef(this);
    }
  };
  const originalDetached = lifetimes.detached || componentConfig.detached;
  lifetimes.detached = function() {
    const mount = originalReady && nativeMounts.get(this);
    if (mount) finishNativeMount(mount);
    try {
      return originalDetached?.apply(this, arguments);
    } finally {
      __fmpComposition.releaseInjects(this);
      __fmpComposition.releaseProvider(this);
      releaseSharedSetupState(this);
      disposeNativeData(this);
    }
  };

  return componentConfig;
}

/**
 * 创建应用
 */
function createApp(appConfig) {
  const runtime = getRuntime();
  return runtime.createApp(appConfig);
}

// 导出API
module.exports = {
  __fmpComposition,
  initVue3Runtime,
  getRuntime,
  createPage,
  createComponent,
  initializeSetupVariables,
  createApp${hasNativeWatchers ? ',\n  attachNativeWatchers' : ''}
};

// 全局注册（可选）
if (typeof global !== 'undefined') {
  global.Vue3MiniRuntime = module.exports;
}
`
  }

  /**
   * 生成自包含的运行时库
   */
  private generateSelfContainedRuntime(featureUsage: Vue3FeatureUsage): string {
    return buildSelfContainedRuntimeCode(featureUsage)
  }

}
