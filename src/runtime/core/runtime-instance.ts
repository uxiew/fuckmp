import type { PageLifecycleHandlers } from './lifecycle-utils.js'

export type RuntimeData = Record<string, unknown>

export interface RuntimeInstance extends Partial<PageLifecycleHandlers> {
  data?: RuntimeData
  setData?: (data: RuntimeData, callback?: () => void) => void
  lifetimes?: Record<string, Function>
  _updateComputed?: () => void
  [key: string]: unknown
}
