/**
 * 运行时类型定义
 */

import type { ComponentConfig } from '../core/component'
import type { PageLoadOptions } from '../core/lifecycle'
import type { RuntimeData, RuntimeInstance } from '../core/runtime-instance'

// 重新导出核心类型
export * from '../core/reactivity'
export * from '../core/lifecycle'
export * from '../core/template'
export * from '../core/di'
export * from '../core/event'
export * from '../core/component'

/**
 * Vue3 API 兼容类型
 */
export interface Ref<T = unknown> {
  value: T
}

export interface ComputedRef<T = unknown> extends Ref<T> {
  readonly value: T
}

export interface ReactiveEffect<T = unknown> {
  (): T
  active: boolean
  deps: unknown[]
}

/**
 * 小程序适配类型
 */
export interface MiniProgramPage {
  data: RuntimeData
  onLoad?(options: PageLoadOptions): void
  onShow?(): void
  onReady?(): void
  onHide?(): void
  onUnload?(): void
  onPullDownRefresh?(): void
  onReachBottom?(): void
  onShareAppMessage?(res: unknown): unknown
  onPageScroll?(res: unknown): void
  onResize?(res: unknown): void
  onTabItemTap?(item: unknown): void
  setData(data: RuntimeData, callback?: () => void): void
  [key: string]: unknown
}

export interface MiniProgramComponent {
  data: RuntimeData
  properties: RuntimeData
  methods: Record<string, Function>
  lifetimes: {
    created?(): void
    attached?(): void
    ready?(): void
    moved?(): void
    detached?(): void
    error?(error: Error): void
  }
  observers: Record<string, Function>
  options: {
    multipleSlots?: boolean
    addGlobalClass?: boolean
    pureDataPattern?: RegExp
  }
  setData(data: RuntimeData, callback?: () => void): void
  triggerEvent(name: string, detail?: unknown, options?: { bubbles?: boolean; composed?: boolean; capturePhase?: boolean }): void
  [key: string]: unknown
}

/**
 * 编译时配置类型
 */
export interface CompileTimeConfig {
  /** 响应式数据配置 */
  reactive?: {
    data: RuntimeData
    computed: NonNullable<ComponentConfig['computed']>
    watch: NonNullable<ComponentConfig['watch']>
  }

  /** 生命周期配置 */
  lifecycle?: {
    hooks: Record<string, Function>
    isPage: boolean
  }

  /** 模板配置 */
  template?: {
    slots: NonNullable<ComponentConfig['slots']>
    conditionals: NonNullable<ComponentConfig['conditionals']>
    lists: NonNullable<ComponentConfig['lists']>
  }

  /** 依赖注入配置 */
  di?: {
    providers: NonNullable<ComponentConfig['providers']>
    injectors: NonNullable<ComponentConfig['injectors']>
    parent?: RuntimeInstance
  }

  /** 事件配置 */
  event?: {
    events: NonNullable<ComponentConfig['events']>
    bindings: NonNullable<ComponentConfig['bindings']>
  }
}

/**
 * 运行时上下文类型
 */
export interface RuntimeContext {
  /** 当前实例 */
  instance: RuntimeInstance

  /** 是否为页面 */
  isPage: boolean

  /** 父实例 */
  parent?: RuntimeInstance

  /** 子实例 */
  children: RuntimeInstance[]

  /** 运行时配置 */
  config: CompileTimeConfig

  /** 性能统计 */
  performance?: {
    startTime: number
    endTime?: number
    duration?: number
  }
}

/**
 * 插件通信类型
 */
export interface PluginMessage {
  type: string
  payload: unknown
  source: string
  target?: string
  timestamp: number
}

/**
 * 运行时事件类型
 */
export interface RuntimeEvent {
  type: 'lifecycle' | 'data' | 'error' | 'performance'
  name: string
  data: unknown
  instance: RuntimeInstance
  timestamp: number
}

/**
 * 性能监控类型
 */
export interface PerformanceMetrics {
  /** 初始化时间 */
  initTime: number

  /** 渲染时间 */
  renderTime: number

  /** 更新时间 */
  updateTime: number

  /** 内存使用 */
  memoryUsage?: {
    used: number
    total: number
  }

  /** 事件处理时间 */
  eventHandlingTime: Record<string, number>

  /** 生命周期执行时间 */
  lifecycleTime: Record<string, number>
}

/**
 * 错误类型
 */
export interface RuntimeError extends Error {
  type: 'runtime' | 'lifecycle' | 'reactive' | 'template' | 'di' | 'event'
  instance?: RuntimeInstance
  context?: unknown
  timestamp: number
}

/**
 * 调试信息类型
 */
export interface DebugInfo {
  /** 实例信息 */
  instance: {
    id: string
    type: 'page' | 'component'
    name: string
    data: RuntimeData
  }

  /** 响应式状态 */
  reactivity: {
    data: RuntimeData
    computed: RuntimeData
    watchers: string[]
  }

  /** 生命周期状态 */
  lifecycle: {
    current: string
    history: string[]
  }

  /** 依赖注入状态 */
  di: {
    provided: RuntimeData
    injected: RuntimeData
  }

  /** 性能指标 */
  performance: PerformanceMetrics
}

/**
 * 工具函数类型
 */
export type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends object ? DeepPartial<T[P]> : T[P]
}

export type DeepReadonly<T> = {
  readonly [P in keyof T]: T[P] extends object ? DeepReadonly<T[P]> : T[P]
}

export type UnwrapRef<T> = T extends Ref<infer V> ? V : T

export type ToRefs<T> = {
  [K in keyof T]: Ref<T[K]>
}

/**
 * 小程序全局类型扩展
 */
declare global {
  namespace WechatMiniprogram {
    interface Wx {
      onError?(callback: (error: string) => void): void
      onUnhandledRejection?(callback: (res: { reason: string }) => void): void
    }
  }

  const wx: WechatMiniprogram.Wx
  function Page(options: MiniProgramPage): void
  function Component(options: MiniProgramComponent): void
  function getCurrentPages(): MiniProgramPage[]
  function getApp<T extends object = Record<string, unknown>>(): T
}
