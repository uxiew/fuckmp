export const nativeStructuralRuntime = `
const nativeShapeVersions = new WeakMap();
const watcherSnapshotIdentities = new WeakMap();
let nativeWatcherReads;

function nativeWatcherRead(target, key, value) {
  if (!nativeWatcherReads) return;
  if (rawObjects.has(value)) nativeWatcherReads.raw = true;
  if (!target) return;
  let reads = nativeWatcherReads.targets.get(target);
  if (!reads) nativeWatcherReads.targets.set(target, reads = new Map());
  reads.set(key, value);
}

function nativeWatcherSnapshot(value, depth, shapeVersions, sourceDepths, seen = new WeakMap(), parents = new WeakMap()) {
  if (!value || typeof value !== 'object') return value;
  const raw = __fmpComposition.toRaw(value);
  if (depth <= 0 || rawObjects.has(raw)) {
    const leaf = {};
    watcherSnapshotIdentities.set(leaf, raw);
    return leaf;
  }
  if (parents.has(value)) return parents.get(value);
  let snapshots = seen.get(value);
  if (!snapshots) seen.set(value, snapshots = new Map());
  if (snapshots.has(depth)) return snapshots.get(depth);
  if (nativeIsDate(value)) return new Date(Date.prototype.getTime.call(value));
  if (proxyTargets.has(value)) shapeVersions.set(raw, nativeShapeVersions.get(raw) || 0);
  const snapshot = Array.isArray(value) ? new Array(value.length) : Object.create(Object.getPrototypeOf(value));
  if (proxyTargets.has(value)) watcherSnapshotIdentities.set(snapshot, raw);
  snapshots.set(depth, snapshot);
  parents.set(value, snapshot);
  for (const key of Object.keys(value)) {
    const nextDepth = sourceDepths ? sourceDepths[key] : depth - 1;
    Object.defineProperty(snapshot, key, {
      value: nativeWatcherSnapshot(value[key], nextDepth === true ? Infinity : nextDepth, shapeVersions, undefined, seen, parents),
      enumerable: true
    });
  }
  parents.delete(value);
  return snapshot;
}

function nativeIsDate(value) {
  return value instanceof Date || Object.prototype.toString.call(value) === '[object Date]';
}

function nativeStructuralSnapshot(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object' || rawObjects.has(__fmpComposition.toRaw(value))) return value;
  if (seen.has(value)) return seen.get(value);
  if (nativeIsDate(value)) {
    const date = new Date(Date.prototype.getTime.call(value));
    seen.set(value, date);
    return date;
  }
  const copy = Array.isArray(value) ? new Array(value.length) : Object.create(Object.getPrototypeOf(value));
  seen.set(value, copy);
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {
      value: nativeStructuralSnapshot(value[key], seen), enumerable: true, writable: true, configurable: true
    });
  }
  return copy;
}

function nativeStructuralEqual(left, right, seen = new WeakMap(), inverse = new WeakMap()) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
    Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  if (watcherSnapshotIdentities.get(left) !== watcherSnapshotIdentities.get(right)) return false;
  if (nativeIsDate(left)) return nativeIsDate(right) && Object.is(left.getTime(), right.getTime());
  if (Array.isArray(left) && (!Array.isArray(right) || left.length !== right.length)) return false;
  if (seen.has(left) || inverse.has(right)) return seen.get(left) === right && inverse.get(right) === left;
  seen.set(left, right);
  inverse.set(right, left);
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key =>
    nativeHasOwn(right, key) && nativeStructuralEqual(left[key], right[key], seen, inverse)
  );
}

const unsafeComputedSnapshot = Symbol();

function nativeComputedSnapshot(value, parents = new WeakSet()) {
  if (value === null || ['undefined', 'string', 'number', 'boolean'].includes(typeof value)) return value;
  if (!value || typeof value !== 'object' || parents.has(value)) return unsafeComputedSnapshot;
  const proto = Object.getPrototypeOf(value);
  const array = Array.isArray(value);
  if (array ? !Array.isArray(proto) : proto !== null &&
    (Object.getPrototypeOf(proto) !== null || proto.constructor?.name !== 'Object')) return unsafeComputedSnapshot;
  const copy = array ? new Array(value.length) : Object.create(proto);
  parents.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !nativeHasOwn(descriptor, 'value')) {
      return unsafeComputedSnapshot;
    }
    const entry = nativeComputedSnapshot(descriptor.value, parents);
    if (entry === unsafeComputedSnapshot) return entry;
    Object.defineProperty(copy, key, { value: entry, enumerable: true });
  }
  parents.delete(value);
  return copy;
}
`
