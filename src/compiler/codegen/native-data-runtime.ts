export const nativeDataRuntime = `
const nativeDataBatches = new WeakMap();

function nativeHasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function nativeNextTick(callback) {
  const batch = nativeDataBatches.get(this);
  const ready = batch?.pending?.done || batch?.inFlight?.done ||
    (!batch?.disposed && typeof wx !== 'undefined' && typeof wx.nextTick === 'function'
      ? new Promise(resolve => wx.nextTick(resolve))
      : Promise.resolve());
  return typeof callback === 'function' ? ready.then(callback) : ready.then(() => {});
}

function nativeDataPath(parts) {
  return parts.map(part => part.notation).join('');
}

function nativeDataContains(parent, child) {
  return child === parent || child.startsWith(parent + '.') || child.startsWith(parent + '[');
}

function scheduleNativeData(instance) {
  const state = nativeDataBatches.get(instance);
  if (state.pending) return state.pending;
  let resolve;
  let acknowledge;
  const done = new Promise(finish => { resolve = finish; });
  const rendered = new Promise(finish => { acknowledge = finish; });
  const batch = { paths: new Map(), computed: new Set(), callbacks: [], done, rendered, release };
  function release(newer) {
    if (!state.batches.delete(batch)) return;
    acknowledge();
    resolve(newer?.done);
  }
  state.batches.add(batch);
  state.pending = batch;
  Promise.resolve().then(() => {
    if (!state.batches.has(batch)) return;
    try {
      if (batch.pre && !instance.__watchersStopped) {
        try {
          instance._runWatchers('pre');
        } catch (error) {
          console.error('原生 pre watcher 执行失败:', error);
        }
      }
      if (!state.batches.has(batch)) return;
      state.pending = null;
      const previous = state.inFlight;
      state.inFlight = batch;
      const values = [];
      const snapshots = new Map();
      for (const [path, parts] of batch.paths) {
        const value = parts.reduce((entry, part) => entry?.[part.key], instance.data);
        if (batch.computed.has(path)) {
          const next = nativeComputedSnapshot(value);
          if (next !== unsafeComputedSnapshot && state.published.has(path) &&
            nativeStructuralEqual(state.published.get(path), next)) continue;
          snapshots.set(path, next);
        }
        values.push([path, toNativeSetupData(value, new WeakSet(), true) ?? null]);
      }
      const complete = () => {
        if (!state.batches.has(batch)) return;
        let newer;
        try {
          if (batch.post && !instance.__watchersStopped) {
            newer = state.pending || (state.inFlight !== batch && state.inFlight);
            if (newer) {
              newer.post = true;
              newer.postDepth = Math.max(newer.postDepth || 0, batch.postDepth || 0);
            } else {
              state.postDepth = batch.postDepth || 0;
              instance._runWatchers('post');
            }
          }
          for (const callback of batch.callbacks) {
            if (!state.batches.has(batch)) break;
            callback.call(instance);
          }
        } finally {
          state.postDepth = undefined;
          if (state.inFlight === batch) state.inFlight = null;
          release(newer);
        }
      };
      if (state.setData && values.length) {
        state.setData.call(instance, Object.fromEntries(values), complete);
        for (const [path, snapshot] of snapshots) {
          if (snapshot === unsafeComputedSnapshot) state.published.delete(path);
          else state.published.set(path, snapshot);
        }
      } else if (previous) {
        previous.rendered.then(complete);
      } else {
        complete();
      }
    } catch (error) {
      if (state.pending === batch) state.pending = null;
      if (state.inFlight === batch) state.inFlight = null;
      release();
      throw error;
    }
  });
  return batch;
}

function queueNativeWatchers(instance) {
  const state = nativeDataBatches.get(instance);
  if (state.disposed) return;
  const entries = instance.__watcherEntries;
  const pre = entries.some(entry => entry.active && entry.flush === 'pre');
  let post = entries.some(entry => entry.active && entry.flush === 'post');
  if (post && state.postDepth === 15) {
    post = false;
    if (!state.pending?.postLimit) {
      scheduleNativeData(instance).postLimit = true;
      console.warn('原生 watcher 更新达到 16 轮上限，已中止本次刷新');
    }
  }
  if (!pre && !post) return;
  const batch = scheduleNativeData(instance);
  batch.pre ||= pre;
  batch.post ||= post;
  if (post && state.postDepth !== undefined) batch.postDepth = state.postDepth + 1;
}

function queueNativeData(instance, patch, callback, computed = false) {
  const state = nativeDataBatches.get(instance);
  if (state.disposed) return;
  const data = instance.data || (instance.data = {});
  const batch = scheduleNativeData(instance);
  const changes = [];
  for (const [key, value] of Object.entries(patch || {})) {
    const parts = Array.from(key.matchAll(/\\[(\\d+)\\]|\\.?([^.[\\]]+)/g), ([notation, index, property]) =>
      ({ notation, key: index ?? property, indexed: index !== undefined }));
    if (!parts.length) continue;
    let parent = data;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i].key;
      if (!nativeHasOwn(parent, part) || !parent[part] || typeof parent[part] !== 'object') {
        Object.defineProperty(parent, part, {
          value: parts[i + 1].indexed ? [] : {}, writable: true, enumerable: true, configurable: true
        });
      }
      parent = parent[part];
    }
    const field = parts[parts.length - 1].key;
    changes.push(nativeDataPath(parts));
    if (value === undefined && parts.length > 1) {
      delete parent[field];
      parts.pop();
    } else {
      Object.defineProperty(parent, field, { value: value === undefined ? null : value, writable: true,
        enumerable: field !== 'length' || !Array.isArray(parent), configurable: field !== 'length' || !Array.isArray(parent) });
      if (parts.length > 1 && field === 'length' && Array.isArray(parent)) parts.pop();
    }
    const path = nativeDataPath(parts);
    if (computed) batch.computed.add(path);
    else {
      const overlaps = key => nativeDataContains(path, key) || nativeDataContains(key, path);
      for (const published of state.published.keys()) {
        if (overlaps(published)) state.published.delete(published);
      }
      for (const pending of batch.computed) {
        if (overlaps(pending)) batch.computed.delete(pending);
      }
    }
    let covered = false;
    for (const child of batch.paths.keys()) {
      if (nativeDataContains(child, path)) {
        covered = true;
        break;
      }
      if (nativeDataContains(path, child)) batch.paths.delete(child);
    }
    if (!covered) batch.paths.set(path, parts);
  }
  if (typeof callback === 'function') batch.callbacks.push(callback);
  if (!computed && changes.length) {
    if (instance.__computedReady) instance._updateComputed(changes);
    instance._queueWatchers?.();
  }
}

function initializeNativeData(instance) {
  const state = nativeDataBatches.get(instance);
  if (state) {
    state.disposed = false;
    return;
  }
  nativeDataBatches.set(instance, {
    setData: instance.setData, published: new Map(), batches: new Set(), pending: null, inFlight: null, disposed: false
  });
  instance._nextTick = nativeNextTick;
  if (typeof instance.setData !== 'function') return;
  instance.setData = function(patch, callback) {
    queueNativeData(this, patch, callback);
  };
  instance._setComputedData = function(patch) {
    queueNativeData(this, patch, undefined, true);
  };
}

function disposeNativeData(instance) {
  const state = nativeDataBatches.get(instance);
  if (!state) return;
  state.disposed = true;
  state.pending = null;
  state.inFlight = null;
  state.published.clear();
  for (const batch of state.batches) batch.release();
}
`
