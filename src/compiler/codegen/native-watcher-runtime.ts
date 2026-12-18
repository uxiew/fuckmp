export const nativeWatcherRuntime = `
const nativeWatcherMethods = {
  _watcherPlainObject(value) {
    if (!value || typeof value !== 'object') return false;
    var proto = Object.getPrototypeOf(value);
    return proto === null || (Object.getPrototypeOf(proto) === null && proto.constructor?.name === 'Object');
  },
  _watcherContainerChanged(value, prev, depth) {
    if (Object.is(value, prev)) return false;
    if (!depth || value == null || prev == null || typeof value !== 'object' || typeof prev !== 'object' ||
        proxyTargets.has(value) || proxyTargets.has(prev) || rawObjects.has(value) || rawObjects.has(prev)) return true;
    if (Array.isArray(value) ? !Array.isArray(prev) || value.length !== prev.length :
        !this._watcherPlainObject(value) || !this._watcherPlainObject(prev)) return true;
    const keys = Object.keys(value);
    return keys.length !== Object.keys(prev).length || keys.some(key =>
      !nativeHasOwn(prev, key) || this._watcherContainerChanged(value[key], prev[key], depth - 1));
  },
  _watcherKey(val, entry, shapeVersions) {
    if (shapeVersions) return nativeWatcherSnapshot(val, entry.deep === true ? Infinity : entry.deep, shapeVersions, entry.sourceDepths);
    if ((entry.isMultiSource || entry.shallowResult) && Array.isArray(val)) {
      return val.slice();
    }
    if (entry.shallowResult && this._watcherPlainObject(val)) {
      return Object.assign(Object.create(null), val);
    }
    return val;
  },
  _watcherChanged(entry, nextVal, nextKey) {
    if (entry.shapeVersions) {
      return !nativeStructuralEqual(nextKey, entry.prevKey);
    }
    if (entry.containerDepth) return this._watcherContainerChanged(nextKey, entry.prevKey, entry.containerDepth);
    if ((entry.isMultiSource || entry.shallowResult) && Array.isArray(nextKey) && Array.isArray(entry.prevKey)) {
      if (nextKey.length !== entry.prevKey.length) return true;
      for (var i = 0; i < nextKey.length; i++) {
        if (this._watcherContainerChanged(nextKey[i], entry.prevKey[i], entry.containerSources?.[i] || 0)) return true;
      }
      return false;
    }
    if (entry.shallowResult && this._watcherPlainObject(nextKey) && this._watcherPlainObject(entry.prevKey)) {
      var keys = Object.keys(nextKey);
      return keys.length !== Object.keys(entry.prevKey).length || keys.some(function(key) {
        return !Object.prototype.hasOwnProperty.call(entry.prevKey, key) || !Object.is(nextKey[key], entry.prevKey[key]);
      });
    }
    return !Object.is(nextVal, entry.prev);
  },
  _watcherTriggerVersions(entry) {
    return (entry.triggerRefs || []).map(name => __fmpComposition.triggerVersion(this[name]));
  },
  _readWatcher(entry) {
    var previousReads = nativeWatcherReads;
    var reads = { raw: false, targets: new Map(), custom: new Set() };
    nativeWatcherReads = reads;
    try {
      var props = entry.propsKeys && __fmpComposition.projectProps(this, entry.propsKeys);
      var val = entry.getter.call(this, props);
      var shapeVersions = entry.deep > 0 ? new Map() : undefined;
      var key = this._watcherKey(val, entry, shapeVersions);
      if (entry.propsKeys && entry.shallowResult && key !== val) {
        val = Array.isArray(key) ? key.slice() :
          Object.create(Object.getPrototypeOf(val), Object.getOwnPropertyDescriptors(key));
      } else if (props && val === props && shapeVersions && entry.deep !== true) {
        val = { ...props };
      }
      const tracked = reads.raw || reads.readCustom;
      if (tracked && this.properties) {
        for (const prop of entry.observedProps) nativeWatcherRead(this.properties, prop, this.properties[prop]);
      }
      entry.rawReads = tracked ? reads.targets : undefined;
      entry.customReads = reads.custom;
      return { val, key, shapeVersions };
    } finally {
      nativeWatcherReads = previousReads;
    }
  },
  _watcherRawDepsChanged(entry) {
    if (!entry.rawReads) return true;
    for (const [target, reads] of entry.rawReads) {
      for (const [key, value] of reads) {
        if (!Object.is(target[key], value)) return true;
      }
    }
    for (const [target, version] of entry.shapeVersions || []) {
      if ((nativeShapeVersions.get(target) || 0) !== version) return true;
    }
    return false;
  },
  _flushWatcherCleanups(entry) {
    if (!entry || !entry.cleanups || !entry.cleanups.length) return;
    var list = entry.cleanups.splice(0);
    for (var i = 0; i < list.length; i++) {
      try {
        list[i]();
      } catch (e) {
        console.error('watcher cleanup 执行失败:', e);
      }
    }
  },
  _initWatchers() {
    if (this.__watchersInit) return;
    this.__watchersInit = true;
    this.__watcherEntries = this._createWatcherEntries();
    initializeNativeData(this);
    this.__watchersInitializing = true;
    try {
      for (var i = 0; i < this.__watcherEntries.length; i++) {
        var entry = this.__watcherEntries[i];
        if (!entry.active) continue;
        var initial = this._readWatcher(entry);
        entry.shapeVersions = initial.shapeVersions;
        entry.prevKey = initial.key;
        entry.prev = entry.deep === true ? nativeStructuralSnapshot(initial.val) : initial.val;
        entry.triggerVersions = this._watcherTriggerVersions(entry);
        if (entry.kind === 'watchEffect' && entry.flush === 'post') {
          entry.pendingInitial = true;
          this._queueWatchers();
        } else if (entry.kind === 'watchEffect') {
          var regEffect = (function(targetEntry) {
            return function(fn) { if (typeof fn === 'function') targetEntry.cleanups.push(fn); };
          })(entry);
          entry.cb.call(this, regEffect);
          if (entry.once) {
            entry.active = false;
            this._flushWatcherCleanups(entry);
          }
        } else if (entry.immediate) {
          var regWatch = (function(targetEntry) {
            return function(fn) { if (typeof fn === 'function') targetEntry.cleanups.push(fn); };
          })(entry);
          entry.cb.call(this, entry.prev, undefined, regWatch);
          if (entry.once) {
            entry.active = false;
            this._flushWatcherCleanups(entry);
          }
        }
      }
    } finally {
      this.__watchersInitializing = false;
    }
    if (this.__watchersDirty) {
      this.__watchersDirty = false;
      this._queueWatchers();
    }
  },
  _queueWatchers() {
    if (!this.__watcherEntries || this.__watchersStopped) return;
    if (this.__watchersInitializing) {
      this.__watchersDirty = true;
      return;
    }
    if (this.__watchersPre) this.__watchersPre.dirty = true;
    this._runWatchers('sync');
    queueNativeWatchers(this);
  },
  _runWatchers(phase) {
    if (!this.__watcherEntries || this.__watchersStopped) return;
    var slot = phase === 'sync' ? '__watchersSync' : '__watchersPre';
    var previous = phase !== 'post' && this[slot];
    if (previous) {
      previous.dirty = true;
      return;
    }
    var run = { dirty: false };
    if (phase !== 'post') this[slot] = run;
    var passes = 0;
    try {
      do {
        run.dirty = false;
        passes++;
        for (var i = 0; i < this.__watcherEntries.length; i++) {
          var entry = this.__watcherEntries[i];
          if (!entry.active || entry.flush !== phase) continue;
          var triggerVersions = this._watcherTriggerVersions(entry);
          var triggered = triggerVersions.some((version, i) => version !== entry.triggerVersions[i]);
          if (!entry.pendingInitial && !triggered && !this._watcherRawDepsChanged(entry)) continue;
          var customTriggered = entry.kind === 'watchEffect' && [...entry.customReads].some(dep =>
            dep.version !== entry.rawReads?.get(dep)?.get('version'));
          var { val: nextVal, key: nextKey, shapeVersions } = this._readWatcher(entry);
          var shapeChanged = false;
          if (shapeVersions) {
            for (const [target, version] of shapeVersions) {
              if (entry.shapeVersions.has(target) && entry.shapeVersions.get(target) !== version) {
                shapeChanged = true;
                break;
              }
            }
            entry.shapeVersions = shapeVersions;
          }
          if (entry.directProp && !this.__watchersReady && nextVal && typeof nextVal === 'object' &&
              nextVal !== entry.prev && nativeStructuralEqual(nextVal, entry.prev)) {
            entry.prev = nextVal;
            entry.prevKey = nextKey;
            continue;
          }
          if (entry.pendingInitial || shapeChanged || triggered || customTriggered ||
              this._watcherChanged(entry, nextVal, nextKey)) {
            entry.pendingInitial = false;
            this._flushWatcherCleanups(entry);
            var oldVal = entry.prev;
            entry.prevKey = nextKey;
            entry.prev = entry.deep === true ? nativeStructuralSnapshot(nextVal) : nextVal;
            entry.triggerVersions = triggerVersions;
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
              this._flushWatcherCleanups(entry);
            }
          }
        }
      } while (run.dirty && passes < 16);
      if (run.dirty) {
        console.warn('原生 watcher 更新达到 16 轮上限，已中止本次刷新');
      }
    } finally {
      if (phase !== 'post') this[slot] = undefined;
    }
  },
  _stopWatcher(index) {
    if (!this.__watcherEntries || !this.__watcherEntries[index]) return;
    var entry = this.__watcherEntries[index];
    if (!entry.active) return;
    entry.active = false;
    this._flushWatcherCleanups(entry);
  },
  _stopAllWatchers() {
    this.__watchersStopped = true;
    if (!this.__watcherEntries) return;
    for (var i = 0; i < this.__watcherEntries.length; i++) {
      this._stopWatcher(i);
    }
  }
};

function attachNativeWatchers(methods) {
  if (methods && typeof methods._createWatcherEntries === 'function') {
    Object.assign(methods, nativeWatcherMethods);
  }
}
`
