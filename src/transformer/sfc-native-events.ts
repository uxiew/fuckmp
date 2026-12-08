import type { TransformContext } from '@/types/index.js'
import { toKebabCase } from './vue-template-node-basic-utils.js'

const nativeEvents = new WeakMap<TransformContext, Map<string, ReadonlySet<string>>>()
const nativeSources = new WeakMap<TransformContext, Map<string, string>>()
const nativeFallbackSlots = new WeakMap<TransformContext, Map<string, ReadonlySet<string>>>()
const genericTags = new WeakMap<TransformContext, Set<string>>()

export function registerNativeSfc(context: TransformContext, tag: string, source: string, events: readonly string[],
  fallbackSlots?: ReadonlySet<string>, generic?: boolean): void {
  const name = toKebabCase(tag)
  const tags = nativeEvents.get(context) ?? new Map()
  tags.set(name, new Set(events))
  nativeEvents.set(context, tags)
  const sources = nativeSources.get(context) ?? new Map()
  sources.set(name, source)
  nativeSources.set(context, sources)
  if (generic) {
    const names = genericTags.get(context) ?? new Set()
    names.add(name)
    genericTags.set(context, names)
  }
  if (fallbackSlots?.size) {
    const slots = nativeFallbackSlots.get(context) ?? new Map()
    slots.set(name, fallbackSlots)
    nativeFallbackSlots.set(context, slots)
  }
}

export function isGenericNativeSfc(context: TransformContext, tag: string): boolean {
  return genericTags.get(context)?.has(toKebabCase(tag)) === true
}

export function nativeSfcSource(context: TransformContext, tag: string): string | undefined {
  return nativeSources.get(context)?.get(toKebabCase(tag))
}

export function isNativeSfcEvent(context: TransformContext, tag: string | undefined, event: string): boolean {
  return tag !== undefined && nativeEvents.get(context)?.get(toKebabCase(tag))?.has(event) === true
}

export function nativeSfcFallbackSlots(context: TransformContext, tag: string): ReadonlySet<string> | undefined {
  return nativeFallbackSlots.get(context)?.get(toKebabCase(tag))
}
