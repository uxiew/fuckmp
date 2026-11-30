/**
 * 组件管理器
 * 统一管理页面和组件的创建、生命周期和销毁
 */

import type { RuntimeData, RuntimeInstance } from './runtime-instance.js'
import { Reactivity, type ComputedDef, type WatcherDef } from './reactivity'
import { Lifecycle, type LifecycleHooks } from './lifecycle'
import { TemplateEngine, type SlotDef, type ConditionalConfig, type ListConfig } from './template'
import { DependencyInjection, type ProviderDef, type InjectorDef } from './di'
import { EventSystem, type EventHandler, type TwoWayBinding } from './event'
import { logger } from '../utils/logger'
import { processComponentConfig } from './component-config-utils.js'
import { createMiniProgramComponentConfig, type MiniProgramComponentConfig } from './component-mini-program-config-utils.js'

/**
 * 组件配置
 */
export interface ComponentConfig {
  // 数据
  data?: RuntimeData
  computed?: Record<string, ComputedDef>
  watch?: Record<string, WatcherDef>

  // 方法
  methods?: Record<string, Function>

  // 生命周期
  lifecycle?: LifecycleHooks

  // 属性
  props?: RuntimeData

  // 依赖注入
  providers?: Record<string, ProviderDef>
  injectors?: Record<string, InjectorDef>

  // 事件
  events?: Record<string, EventHandler>
  bindings?: Record<string, TwoWayBinding>

  // 模板
  slots?: Record<string, SlotDef>
  conditionals?: Record<string, ConditionalConfig>
  lists?: Record<string, ListConfig>

  // 其他配置
  mixins?: ComponentConfig[]
  extends?: ComponentConfig
  parent?: RuntimeInstance
}

/**
 * 组件管理器配置
 */
export interface ComponentManagerConfig {
  debug?: boolean
  enableMixins?: boolean
  enableInheritance?: boolean
}

/**
 * 组件管理器依赖
 */
export interface ComponentDependencies {
  reactivity: Reactivity
  lifecycle: Lifecycle
  template: TemplateEngine
  di: DependencyInjection
  event: EventSystem
}

/**
 * 组件管理器
 */
export class ComponentManager {
  private config: ComponentManagerConfig
  private reactivity: Reactivity
  private lifecycle: Lifecycle
  private template: TemplateEngine
  private di: DependencyInjection
  private event: EventSystem
  private instances: Map<RuntimeInstance, ComponentInstance> = new Map()
  private initialized = false

  constructor(config: ComponentManagerConfig = {}, deps?: ComponentDependencies) {
    this.config = {
      debug: false,
      enableMixins: true,
      enableInheritance: true,
      ...config
    }

    this.reactivity = deps?.reactivity ?? new Reactivity(config)
    this.lifecycle = deps?.lifecycle ?? new Lifecycle(config)
    this.template = deps?.template ?? new TemplateEngine(config)
    this.di = deps?.di ?? new DependencyInjection(config)
    this.event = deps?.event ?? new EventSystem(config)
  }

  /**
   * 设置依赖
   */
  setDependencies(deps: ComponentDependencies): void {
    this.reactivity = deps.reactivity
    this.lifecycle = deps.lifecycle
    this.template = deps.template
    this.di = deps.di
    this.event = deps.event
  }

  /**
   * 初始化组件管理器
   */
  async initialize(): Promise<void> {
    if (this.initialized) {
      return
    }

    logger.debug('初始化组件管理器')
    this.initialized = true
  }

  /**
   * 创建页面
   */
  createPage(config: ComponentConfig): MiniProgramComponentConfig {
    const processedConfig = this.processConfig(config)
    const pageInstance = this.createInstance(processedConfig, true)

    // 返回小程序页面配置
    return this.generateMiniProgramConfig(pageInstance, true)
  }

  /**
   * 创建组件
   */
  createComponent(config: ComponentConfig): MiniProgramComponentConfig {
    const processedConfig = this.processConfig(config)
    const componentInstance = this.createInstance(processedConfig, false)

    // 返回小程序组件配置
    return this.generateMiniProgramConfig(componentInstance, false)
  }

  /**
   * 处理配置
   */
  private processConfig(config: ComponentConfig): ComponentConfig {
    return processComponentConfig(config, this.config)
  }

  /**
   * 创建实例
   */
  private createInstance(config: ComponentConfig, isPage: boolean): ComponentInstance {
    const instance = new ComponentInstance(config)

    // 设置各个系统
    this.reactivity.setupInstance(instance.getRawInstance(), {
      data: config.data || {},
      computed: config.computed || {},
      watch: config.watch || {}
    })

    this.lifecycle.setupInstance(instance.getRawInstance(), config.lifecycle || {}, isPage)

    this.template.setupInstance(instance.getRawInstance(), {
      slots: config.slots || {},
      conditionals: config.conditionals || {},
      lists: config.lists || {}
    })

    this.di.setupInstance(instance.getRawInstance(), {
      providers: config.providers || {},
      injectors: config.injectors || {},
      parent: config.parent
    })

    this.event.setupInstance(instance.getRawInstance(), {
      events: config.events || {},
      bindings: config.bindings || {}
    })

    this.instances.set(instance.getRawInstance(), instance)
    return instance
  }

  /**
   * 生成小程序配置
   */
  private generateMiniProgramConfig(instance: ComponentInstance, isPage: boolean): MiniProgramComponentConfig {
    const config = instance.getConfig()
    const rawInstance = instance.getRawInstance()

    return createMiniProgramComponentConfig(config, rawInstance, isPage, {
      updateComputed: (rawInstance: RuntimeInstance) => {
        const reactivityInstance = this.reactivity.getInstance(rawInstance)
        if (reactivityInstance) {
          reactivityInstance.updateComputed()
        }
      },
      triggerWatchers: (rawInstance: RuntimeInstance, changedData: RuntimeData) => {
        const reactivityInstance = this.reactivity.getInstance(rawInstance)
        if (reactivityInstance) {
          reactivityInstance.triggerWatchers(changedData)
        }
      },
      ref: <T>(value: T, rawInstance: RuntimeInstance) => this.reactivity.ref(value, rawInstance),
      reactive: <T extends object>(target: T, rawInstance: RuntimeInstance) => this.reactivity.reactive(target, rawInstance),
      computed: <T>(getter: () => T, rawInstance: RuntimeInstance) => this.reactivity.computed(getter, rawInstance)
    })
  }

  /**
   * 获取实例
   */
  getInstance(rawInstance: RuntimeInstance): ComponentInstance | undefined {
    return this.instances.get(rawInstance)
  }

  /**
   * 清理实例
   */
  cleanupInstance(rawInstance: RuntimeInstance): void {
    const instance = this.instances.get(rawInstance)
    if (instance) {
      // 清理各个系统
      this.reactivity.cleanupInstance(rawInstance)
      this.lifecycle.cleanupInstance(rawInstance)
      this.template.cleanupInstance(rawInstance)
      this.di.cleanupInstance(rawInstance)
      this.event.cleanupInstance(rawInstance)

      instance.cleanup()
      this.instances.delete(rawInstance)
    }
  }

  /**
   * 销毁组件管理器
   */
  destroy(): void {
    for (const rawInstance of this.instances.keys()) {
      this.cleanupInstance(rawInstance)
    }
    this.instances.clear()
    this.initialized = false
  }

  /**
   * 检查是否已初始化
   */
  isInitialized(): boolean {
    return this.initialized
  }
}

/**
 * 组件实例
 */
class ComponentInstance {
  private config: ComponentConfig
  private rawInstance: RuntimeInstance = {}

  constructor(config: ComponentConfig) {
    this.config = config
  }

  /**
   * 获取配置
   */
  getConfig(): ComponentConfig {
    return this.config
  }

  /**
   * 获取原始实例
   */
  getRawInstance(): RuntimeInstance {
    return this.rawInstance
  }

  /**
   * 清理
   */
  cleanup(): void {
    // 清理逻辑
  }
}
