/**
 * 小程序页面/组件配置生成 helper。
 */

import type { ComponentConfig } from './component.js'
import type { PageLifecycleHandlers } from './lifecycle-utils.js'
import type { RuntimeComputed, RuntimeRef } from './reactivity-proxy-helpers.js'
import type { RuntimeData, RuntimeInstance } from './runtime-instance.js'

export interface MiniProgramRuntimeApi {
  updateComputed: (rawInstance: RuntimeInstance) => void
  triggerWatchers: (rawInstance: RuntimeInstance, changedData: RuntimeData) => void
  ref: <T>(value: T, rawInstance: RuntimeInstance) => RuntimeRef<T>
  reactive: <T extends object>(target: T, rawInstance: RuntimeInstance) => T
  computed: <T>(getter: () => T, rawInstance: RuntimeInstance) => RuntimeComputed<T>
}

export interface MiniProgramComponentConfig extends Partial<PageLifecycleHandlers> {
  data: RuntimeData
  _updateComputed: () => void
  _triggerWatchers: (changedData: RuntimeData) => void
  ref: <T>(value: T) => RuntimeRef<T>
  reactive: <T extends object>(target: T) => T
  computed: <T>(getter: () => T) => RuntimeComputed<T>
  lifetimes?: Record<string, Function>
  options?: { multipleSlots: boolean; addGlobalClass: boolean }
  properties?: RuntimeData
  observers?: Record<string, (this: MiniProgramComponentConfig, value: unknown) => void>
  [key: string]: unknown
}

/**
 * 根据组件实例状态生成小程序 Page/Component 配置对象。
 */
export function createMiniProgramComponentConfig(
  config: ComponentConfig,
  rawInstance: RuntimeInstance,
  isPage: boolean,
  runtimeApi: MiniProgramRuntimeApi
): MiniProgramComponentConfig {
  const miniProgramConfig: MiniProgramComponentConfig = {
    data: config.data || {},

    // 添加运行时方法
    _updateComputed: () => runtimeApi.updateComputed(rawInstance),
    _triggerWatchers: changedData => runtimeApi.triggerWatchers(rawInstance, changedData),

    // 添加响应式 API
    ref: <T>(value: T) => runtimeApi.ref(value, rawInstance),
    reactive: <T extends object>(target: T) => runtimeApi.reactive(target, rawInstance),
    computed: <T>(getter: () => T) => runtimeApi.computed(getter, rawInstance)
  }

  // 添加方法
  if (config.methods) {
    Object.assign(miniProgramConfig, config.methods)
  }

  if (isPage) {
    attachPageLifecycleHooks(miniProgramConfig, rawInstance)
  } else {
    attachComponentOptions(miniProgramConfig, config, rawInstance)
  }

  return miniProgramConfig
}

function attachPageLifecycleHooks(miniProgramConfig: MiniProgramComponentConfig, rawInstance: RuntimeInstance): void {
  if (rawInstance.onLoad) miniProgramConfig.onLoad = rawInstance.onLoad
  if (rawInstance.onShow) miniProgramConfig.onShow = rawInstance.onShow
  if (rawInstance.onReady) miniProgramConfig.onReady = rawInstance.onReady
  if (rawInstance.onHide) miniProgramConfig.onHide = rawInstance.onHide
  if (rawInstance.onUnload) miniProgramConfig.onUnload = rawInstance.onUnload
}

function attachComponentOptions(miniProgramConfig: MiniProgramComponentConfig, config: ComponentConfig, rawInstance: RuntimeInstance): void {
  if (rawInstance.lifetimes) {
    miniProgramConfig.lifetimes = rawInstance.lifetimes
  }

  miniProgramConfig.options = {
    multipleSlots: true,
    addGlobalClass: true
  }

  miniProgramConfig.properties = config.props || {}
  miniProgramConfig.observers = {}

  if (config.watch) {
    for (const key of Object.keys(config.watch)) {
      miniProgramConfig.observers[key] = function (newVal) {
        this._triggerWatchers({ [key]: newVal })
      }
    }
  }
}
