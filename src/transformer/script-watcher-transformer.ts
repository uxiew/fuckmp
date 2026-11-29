/**
 * 将静态分析后的 Vue watch/watchEffect/onWatcherCleanup 转换为原生小程序实现：
 * - onLoad (Page) / lifetimes.attached (Component) 初始化快照并挂载 setData 后依赖比较
 * - Component props 同步注册原生 observers
 * - onUnload (Page) / lifetimes.detached (Component) 自动停止并执行 cleanup
 * - 支持 stop() 句柄、immediate、deep、once、onWatcherCleanup / onCleanup
 */

import type { NativeWatcherSpec } from '@/parser/script-watcher-utils.js'
import type { TransformContext } from '@/types/index.js'

export function applyNativeWatchers(
  specs: NativeWatcherSpec[],
  context: TransformContext
): void {
  if (!specs.length) return

  const entriesCode = specs.map((spec) => `{
      kind: ${JSON.stringify(spec.kind)},
      getter: ${spec.sourceGetterCode},
      cb: ${spec.callbackCode},
      immediate: ${spec.immediate},
      deep: ${spec.deep},
      once: ${spec.once},
      isMultiSource: ${spec.isMultiSource},
      active: true,
      cleanups: [],
      prev: undefined,
      prevKey: undefined
    }`).join(',\n    ')

  context.methods._watcherSnapshot = {
    params: ['val', 'deep'],
    isAsync: false,
    body: `(val, deep) => {
    if (!deep || val === null || typeof val !== 'object') return val;
    try {
      return JSON.parse(JSON.stringify(val));
    } catch (e) {
      return val;
    }
  }`
  }

  context.methods._watcherKey = {
    params: ['val', 'deep', 'isMulti'],
    isAsync: false,
    body: `(val, deep, isMulti) => {
    if (deep) {
      try {
        return JSON.stringify(val);
      } catch (e) {
        return String(val);
      }
    }
    if (isMulti && Array.isArray(val)) {
      return val.slice();
    }
    return val;
  }`
  }

  context.methods._watcherChanged = {
    params: ['entry', 'nextVal', 'nextKey'],
    isAsync: false,
    body: `(entry, nextVal, nextKey) => {
    if (entry.deep) {
      return nextKey !== entry.prevKey;
    }
    if (entry.isMultiSource && Array.isArray(nextKey) && Array.isArray(entry.prevKey)) {
      if (nextKey.length !== entry.prevKey.length) return true;
      for (var i = 0; i < nextKey.length; i++) {
        if (!Object.is(nextKey[i], entry.prevKey[i])) return true;
      }
      return false;
    }
    return !Object.is(nextVal, entry.prev);
  }`
  }

  context.methods._flushWatcherCleanups = {
    params: ['entry', '_unused'],
    isAsync: false,
    body: `(entry, _unused) => {
    if (!entry || !entry.cleanups || !entry.cleanups.length) return;
    var list = entry.cleanups.splice(0);
    for (var i = 0; i < list.length; i++) {
      try {
        list[i]();
      } catch (e) {
        console.error('watcher cleanup 执行失败:', e);
      }
    }
  }`
  }

  context.methods._initWatchers = {
    params: [],
    isAsync: false,
    body: `() => {
    if (this.__watchersInit) return;
    this.__watchersInit = true;
    var self = this;
    this.__watcherEntries = [
    ${entriesCode}
    ];
    if (typeof this.setData === 'function' && !this.__watcherSetDataWrapped) {
      this.__watcherSetDataWrapped = true;
      var origSetData = this.setData;
      this.setData = function() {
        var res = origSetData.apply(this, arguments);
        if (this.__watchersRunning) {
          this.__watchersDirty = true;
        } else {
          this._runWatchers();
        }
        return res;
      };
    }
    this.__watchersRunning = true;
    try {
      for (var i = 0; i < this.__watcherEntries.length; i++) {
        var entry = this.__watcherEntries[i];
        if (!entry.active) continue;
        var initialVal = entry.getter.call(this);
        entry.prev = this._watcherSnapshot(initialVal, entry.deep);
        entry.prevKey = this._watcherKey(initialVal, entry.deep, entry.isMultiSource);
        if (entry.kind === 'watchEffect') {
          var regEffect = (function(targetEntry) {
            return function(fn) { if (typeof fn === 'function') targetEntry.cleanups.push(fn); };
          })(entry);
          entry.cb.call(this, regEffect);
          if (entry.once) entry.active = false;
        } else if (entry.immediate) {
          var regWatch = (function(targetEntry) {
            return function(fn) { if (typeof fn === 'function') targetEntry.cleanups.push(fn); };
          })(entry);
          entry.cb.call(this, entry.prev, undefined, regWatch);
          if (entry.once) entry.active = false;
        }
      }
    } finally {
      this.__watchersRunning = false;
    }
    if (this.__watchersDirty) {
      this.__watchersDirty = false;
      this._runWatchers();
    }
  }`
  }

  context.methods._runWatchers = {
    params: [],
    isAsync: false,
    body: `() => {
    if (!this.__watcherEntries || this.__watchersRunning) {
      if (this.__watchersRunning) this.__watchersDirty = true;
      return;
    }
    this.__watchersRunning = true;
    var passes = 0;
    try {
      do {
        this.__watchersDirty = false;
        passes++;
        for (var k in this) {
          if (this[k] && this[k]._isComputed) {
            this[k]._dirty = true;
          }
        }
        for (var i = 0; i < this.__watcherEntries.length; i++) {
          var entry = this.__watcherEntries[i];
          if (!entry.active) continue;
          var nextVal = entry.getter.call(this);
          var nextKey = this._watcherKey(nextVal, entry.deep, entry.isMultiSource);
          if (this._watcherChanged(entry, nextVal, nextKey)) {
            this._flushWatcherCleanups(entry, 0);
            var oldVal = entry.prev;
            entry.prev = this._watcherSnapshot(nextVal, entry.deep);
            entry.prevKey = nextKey;
            var registerCleanup = (function(targetEntry) {
              return function(fn) {
                if (typeof fn === 'function') targetEntry.cleanups.push(fn);
              };
            })(entry);
            if (entry.kind === 'watchEffect') {
              entry.cb.call(this, registerCleanup);
            } else {
              entry.cb.call(this, entry.prev, oldVal, registerCleanup);
            }
            if (entry.once) {
              entry.active = false;
            }
          }
        }
      } while (this.__watchersDirty && passes < 16);
    } finally {
      this.__watchersRunning = false;
    }
  }`
  }

  context.methods._stopWatcher = {
    params: ['index', '_unused'],
    isAsync: false,
    body: `(index, _unused) => {
    if (!this.__watcherEntries || !this.__watcherEntries[index]) return;
    var entry = this.__watcherEntries[index];
    if (!entry.active) return;
    entry.active = false;
    this._flushWatcherCleanups(entry, 0);
  }`
  }

  context.methods._stopAllWatchers = {
    params: [],
    isAsync: false,
    body: `() => {
    if (!this.__watcherEntries) return;
    for (var i = 0; i < this.__watcherEntries.length; i++) {
      this._stopWatcher(i, 0);
    }
  }`
  }

  // 暴露具名 stop 句柄为实例方法
  specs.forEach((spec, index) => {
    if (spec.stopHandle) {
      context.methods[spec.stopHandle] = {
        params: [],
        isAsync: false,
        body: `() => {\n    this._stopWatcher(${index}, 0);\n  }`
      }
    }
  })

  // 挂载到原生生命周期
  const mountHook = context.isPage ? 'onLoad' : 'attached'
  const unmountHook = context.isPage ? 'onUnload' : 'detached'

  context.lifecycle[mountHook] = context.lifecycle[mountHook]
    ? `this._initWatchers();\n${context.lifecycle[mountHook]}`
    : 'this._initWatchers();'

  context.lifecycle[unmountHook] = context.lifecycle[unmountHook]
    ? `${context.lifecycle[unmountHook]}\nthis._stopAllWatchers();`
    : 'this._stopAllWatchers();'

  // Component props 监听器同步注册原生 observers
  if (!context.isPage) {
    const allObservedProps = new Set<string>()
    for (const spec of specs) {
      for (const prop of spec.observedProps) {
        allObservedProps.add(prop)
      }
    }
    for (const prop of allObservedProps) {
      if (!context.watch[prop]) {
        context.watch[prop] = `function() {\n    if (typeof this._runWatchers === 'function') {\n      this._runWatchers();\n    }\n  }`
      }
    }
  }
}
