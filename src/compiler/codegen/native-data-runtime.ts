export const nativeDataRuntime = `
const nativeDataBatches = new WeakMap();
let nativeSelfInstance = 0;

function nativeHasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function nativeNextTick(callback) {
  const batch = nativeDataBatches.get(this);
  let ready = batch?.pending?.done || batch?.inFlight?.done ||
    (!batch?.disposed && typeof wx !== 'undefined' && typeof wx.nextTick === 'function'
      ? new Promise(resolve => wx.nextTick(resolve))
      : Promise.resolve());
  if (batch?.templateRefs?.ready) ready = Promise.all([ready, batch.templateRefs.ready]);
  return typeof callback === 'function' ? ready.then(callback) : ready.then(() => {});
}

function initializeNativeTemplateRefs(instance, entries, isPage) {
  if (!entries?.length) return;
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const state = nativeDataBatches.get(instance);
  const refs = { entries, isPage, ready, resolveReady, started: false, values: new Map(), loaded: new Set() };
  state.templateRefs = refs;
  for (const name of new Set(entries.filter(entry => entry.deferred && !entry.multiple).flatMap(entry => entry.names))) {
    const candidates = entries.filter(entry => entry.names.includes(name)).reverse();
    instance[name] = new Proxy(instance[name], {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop !== 'value' || state.templateRefs !== refs || !refs.started) return value;
        for (const { selector, deferred, loading } of candidates) {
          const child = deferred && (!loading || refs.loaded.has(selector))
            ? instance.selectComponent?.(selector) : refs.values.get(selector);
          if (child != null) return child;
        }
        return null;
      }
    });
  }
}

function nativeDeferredRefReady(event) {
  const refs = nativeDataBatches.get(this)?.templateRefs;
  const marker = event?.currentTarget?.dataset?.fmpRefMarker;
  if (!refs || !marker) return;
  const selector = '.' + marker;
  if (!refs.entries.some(entry => entry.deferred && entry.selector === selector)) return;
  refs.loaded.add(selector);
  if (refs.started) return refreshNativeTemplateRefs(this, refs);
}

function notifyNativeDeferredRef(instance) {
  const route = instance.dataset?.fmpRefRoute;
  if (route && String(instance.is ?? '').replace(/^[/]/, '') === route) instance.triggerEvent?.('fmprefready');
}

function createNativeRefQuery(instance, isPage) {
  if (typeof instance.createSelectorQuery === 'function') return instance.createSelectorQuery();
  if (typeof wx === 'undefined' || typeof wx.createSelectorQuery !== 'function') return;
  const query = wx.createSelectorQuery();
  return isPage ? query : query.in(instance);
}

function refreshNativeTemplateRefs(instance, refs) {
  const values = new Map();
  const elements = refs.entries.filter(entry => !entry.component);
  for (const { selector, component, loading, multiple, route } of refs.entries) {
    if (!component) continue;
    if (multiple) {
      const children = instance.selectAllComponents?.(selector) ?? [];
      values.set(selector, route ? Array.from(children).filter(child => {
        const native = exportedComponentInstances.get(child) ?? child;
        return String(native?.is ?? '').replace(/^[/]/, '') === route;
      }) : Array.from(children));
      continue;
    }
    const child = (!loading || refs.loaded.has(selector)) ? instance.selectComponent?.(selector) : null;
    if (child != null) values.set(selector, child);
  }
  const query = elements.length ? createNativeRefQuery(instance, refs.isPage) : undefined;
  const pending = query ? new Promise(resolve => {
    for (const { selector, multiple } of elements) {
      if (multiple) query.selectAll(selector).fields({ id: true, dataset: true });
      else query.select(selector).boundingClientRect();
    }
    query.exec(results => {
      elements.forEach(({ selector, multiple }, index) => {
        if (multiple) {
          const previous = new Map((refs.values.get(selector) ?? []).map(handle => [handle.selector, handle]));
          values.set(selector, (results?.[index] ?? []).flatMap(row => {
            const rowIndex = row.dataset?.fmpRefIndex;
            if (rowIndex == null) return [];
            const rowSelector = selector + '-row-' + rowIndex;
            return [previous.get(rowSelector) ?? {
              selector: rowSelector,
              query: () => createNativeRefQuery(instance, refs.isPage)?.select(rowSelector)
            }];
          }));
          return;
        }
        if (results?.[index]) {
          values.set(selector, refs.values.get(selector) ?? {
            selector,
            query: () => createNativeRefQuery(instance, refs.isPage)?.select(selector)
          });
        }
      });
      resolve();
    });
  }) : Promise.resolve();
  const update = pending.then(() => {
    const state = nativeDataBatches.get(instance);
    if (state.disposed || state.templateRefs !== refs) return;
    if (refs.refresh !== update) return refs.refresh;
    const bindings = new Map();
    for (const { names, selector, multiple } of refs.entries) {
      for (const name of names) {
        if (multiple) bindings.set(name, [...(Array.isArray(bindings.get(name)) ? bindings.get(name) : []), ...(values.get(selector) ?? [])]);
        else if (!Array.isArray(bindings.get(name)) && (values.has(selector) || !bindings.has(name))) {
          bindings.set(name, values.get(selector) ?? null);
        }
      }
    }
    refs.values = values;
    const changed = [];
    for (const [name, value] of bindings) {
      const previous = instance[name]._value;
      if (Object.is(previous, value) || (Array.isArray(previous) && Array.isArray(value) &&
        previous.length === value.length && previous.every((item, index) => Object.is(item, value[index])))) continue;
      changed.push(name);
      instance[name].value = value;
    }
    if (changed.length) {
      if (instance.__computedReady) instance._updateComputed?.(changed);
      instance._queueWatchers?.();
    }
  });
  refs.refresh = update;
  return update;
}

async function mountWithNativeTemplateRefs(instance, callback, args) {
  const state = nativeDataBatches.get(instance);
  const refs = state?.templateRefs;
  if (!refs || state.disposed || refs.started) return;
  await (state.pending || state.inFlight)?.rendered;
  if (state.disposed || state.templateRefs !== refs) return;
  refs.started = true;
  try {
    await refreshNativeTemplateRefs(instance, refs);
  } catch (error) {
    console.error('原生模板 ref 查询失败:', error);
  } finally {
    refs.resolveReady();
    refs.ready = null;
  }
  if (!state.disposed && state.templateRefs === refs) return callback?.apply(instance, args);
}

function nativeDataPath(parts) {
  return parts.map(part => part.notation).join('');
}

function nativeDataContains(parent, child) {
  return child === parent || child.startsWith(parent + '.') || child.startsWith(parent + '[');
}

function visitNativeRawObjects(value, data, parts, visit, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || !data || typeof data !== 'object') return;
  value = __fmpComposition.toRaw(value);
  if (seen.has(value)) return;
  if (rawObjects.has(value)) {
    visit(value, data, parts);
    return;
  }
  seen.add(value);
  const live = __fmpComposition.toRaw(data) === value;
  for (const key of Object.keys(value)) {
    if (!nativeHasOwn(data, key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.value || typeof descriptor.value !== 'object') continue;
    const notation = Array.isArray(value) && /^(0|[1-9]\\d*)$/.test(key) && Number(key) < 4294967295
      ? '[' + key + ']' : '.' + key;
    if (live || /[.\\[\\]]/.test(key)) {
      visitNativeRawObjects(descriptor.value, data[key], parts, () => visit(value, data, parts), seen);
    } else {
      visitNativeRawObjects(descriptor.value, data[key], [...parts, { key, notation }], visit, seen);
    }
  }
  seen.delete(value);
}

function refreshNativeRawSnapshots(data, state, paths, computedSnapshots) {
  if (!hasMarkedRaw) return;
  const projections = new WeakMap();
  const updates = new Map();
  function refresh(source, previous, parts) {
    if (!projections.has(source)) projections.set(source, toNativeSetupData(source, undefined, true));
    const projected = projections.get(source);
    if (__fmpComposition.toRaw(previous) !== source && nativeStructuralEqual(previous, projected)) return;
    updates.set(nativeDataPath(parts), { parts, projected });
  }
  for (const [name, read] of state.setupSources) {
    visitNativeRawObjects(read(), data[name], [{ key: name, notation: name }], refresh);
  }
  const refreshedComputed = new Set();
  for (const [path, { parts, projected }] of updates) {
    const parent = parts.slice(0, -1).reduce((entry, part) => entry[part.key], data);
    const field = parts[parts.length - 1].key;
    Object.defineProperty(parent, field, { value: projected, writable: true, enumerable: true, configurable: true });
    mergeNativeDataPath(paths, path, parts);
    const name = parts[0].key;
    if (state.published.has(name) || computedSnapshots.has(name)) refreshedComputed.add(name);
  }
  for (const name of refreshedComputed) {
    computedSnapshots.set(name, nativeComputedSnapshot(data[name]));
  }
}

function mergeNativeDataPath(paths, path, parts) {
  for (const child of paths.keys()) {
    if (nativeDataContains(child, path)) return;
    if (nativeDataContains(path, child)) paths.delete(child);
  }
  paths.set(path, parts);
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
      const snapshots = new Map();
      for (const path of batch.computed) {
        const parts = batch.paths.get(path);
        if (!parts) continue;
        const value = parts.reduce((entry, part) => entry?.[part.key], instance.data);
        const next = nativeComputedSnapshot(value);
        if (next !== unsafeComputedSnapshot && state.published.has(path) &&
          nativeStructuralEqual(state.published.get(path), next)) {
          batch.paths.delete(path);
        } else {
          snapshots.set(path, next);
        }
      }
      if (state.setData && batch.paths.size) refreshNativeRawSnapshots(instance.data, state, batch.paths, snapshots);
      const values = [];
      for (const [path, parts] of batch.paths) {
        const value = parts.reduce((entry, part) => entry?.[part.key], instance.data);
        let cyclic = false;
        const projected = toNativeSetupData(value, undefined, true, () => { cyclic = true; }) ?? null;
        if (cyclic) {
          const parent = parts.slice(0, -1).reduce((entry, part) => entry[part.key], instance.data);
          parent[parts[parts.length - 1].key] = projected;
        }
        values.push([path, projected]);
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
        state.setData.call(instance, Object.fromEntries(values), () => {
          const refs = state.templateRefs;
          if (!state.batches.has(batch) || !refs?.started) return complete();
          Promise.resolve().then(() => refreshNativeTemplateRefs(instance, refs)).then(complete, error => {
            console.error('原生模板 ref 查询失败:', error);
            complete();
          });
        });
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

const nativePathCache = new Map();

function parseNativeDataPath(key) {
  if (!key) return [];
  if (key.indexOf('.') === -1 && key.indexOf('[') === -1) {
    return [{ notation: key, key, indexed: false }];
  }
  let cached = nativePathCache.get(key);
  if (!cached) {
    cached = Array.from(key.matchAll(/\\[(\\d+)\\]|\\.?([^.[\\]]+)/g), ([notation, index, property]) =>
      ({ notation, key: index ?? property, indexed: index !== undefined }));
    if (nativePathCache.size >= 2048) nativePathCache.clear();
    nativePathCache.set(key, cached);
  }
  return cached.slice();
}

function queueNativeData(instance, patch, callback, computed = false) {
  const state = nativeDataBatches.get(instance);
  if (state.disposed) return;
  const data = instance.data || (instance.data = {});
  let batch = null;
  const changes = [];
  for (const [key, value] of Object.entries(patch || {})) {
    const parts = parseNativeDataPath(key);
    if (!parts.length) continue;
    batch ||= scheduleNativeData(instance);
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
      const normalized = value === undefined ? null : value;
      const isArrayLength = field === 'length' && Array.isArray(parent);
      if (field !== '__proto__' && !isArrayLength && nativeHasOwn(parent, field)) {
        parent[field] = normalized;
      } else {
        Object.defineProperty(parent, field, { value: normalized, writable: true,
          enumerable: !isArrayLength, configurable: !isArrayLength });
      }
      if (parts.length > 1 && isArrayLength) parts.pop();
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
    mergeNativeDataPath(batch.paths, path, parts);
  }
  if (typeof callback === 'function') {
    batch ||= scheduleNativeData(instance);
    batch.callbacks.push(callback);
  }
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
    setData: instance.setData, published: new Map(), setupSources: new Map(),
    batches: new Set(), pending: null, inFlight: null, disposed: false
  });
  instance._nextTick = nativeNextTick;
  if (typeof instance.setData !== 'function') return;
  if (instance.data?.__fmpSelfInstance === '') instance.setData({ __fmpSelfInstance: String(++nativeSelfInstance) });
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
  state.setupSources.clear();
  for (const batch of state.batches) batch.release();
  const refs = state.templateRefs;
  if (refs) {
    state.templateRefs = null;
    refs.resolveReady();
    for (const { names } of refs.entries) for (const name of names) instance[name].value = null;
  }
}
`
