import type { TransformContext } from '@/types/index.js'
import { toKebabCase } from './vue-template-node-basic-utils.js'

const nativeEvents = new WeakMap<TransformContext, Map<string, ReadonlySet<string>>>()

export function registerNativeSfcEvents(context: TransformContext, tag: string, events: readonly string[]): void {
  const tags = nativeEvents.get(context) ?? new Map()
  tags.set(toKebabCase(tag), new Set(events))
  nativeEvents.set(context, tags)
}

export function isNativeSfcEvent(context: TransformContext, tag: string | undefined, event: string): boolean {
  return tag !== undefined && nativeEvents.get(context)?.get(toKebabCase(tag))?.has(event) === true
}
