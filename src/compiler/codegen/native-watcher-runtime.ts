export const nativeWatcherRuntime = `
const nativeWatcherMethods = {
  _watcherSnapshot(val, deep) {
    if (!deep || val === null || typeof val !== 'object') return val;
    try {
      return JSON.parse(JSON.stringify(val));
    } catch (e) {
      return val;
    }
  },
  _watcherKey(val, deep, isMulti) {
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
  },
  _watcherChanged(entry, nextVal, nextKey) {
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
      this.__watchersRunning = false;
    }
    if (this.__watchersDirty) {
      this.__watchersDirty = false;
      this._runWatchers();
    }
  },
  _runWatchers() {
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
            this._flushWatcherCleanups(entry);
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
              this._flushWatcherCleanups(entry);
            }
          }
        }
      } while (this.__watchersDirty && passes < 16);
    } finally {
      this.__watchersRunning = false;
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
