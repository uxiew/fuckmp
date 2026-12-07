/**
 * Vue 相关类型定义
 */

/**
 * Vue3 宏定义
 */
export const VUE3_MACROS = {
  // <script setup> 编译时宏
  defineProps: 'defineProps',
  defineEmits: 'defineEmits',
  defineExpose: 'defineExpose',
  defineOptions: 'defineOptions',
  defineSlots: 'defineSlots',
  defineModel: 'defineModel',
  withDefaults: 'withDefaults',
  useTemplateRef: 'useTemplateRef',
  useId: 'useId',
  
  // 运行时 API
  ref: 'ref',
  shallowRef: 'shallowRef',
  reactive: 'reactive',
  shallowReactive: 'shallowReactive',
  readonly: 'readonly',
  shallowReadonly: 'shallowReadonly',
  computed: 'computed',
  toRef: 'toRef',
  toRefs: 'toRefs',
  unref: 'unref',
  toValue: 'toValue',
  isRef: 'isRef',
  isReactive: 'isReactive',
  isReadonly: 'isReadonly',
  toRaw: 'toRaw',
  markRaw: 'markRaw',
  triggerRef: 'triggerRef',
  customRef: 'customRef',
  watch: 'watch',
  watchEffect: 'watchEffect',
  watchPostEffect: 'watchPostEffect',
  watchSyncEffect: 'watchSyncEffect',
  onWatcherCleanup: 'onWatcherCleanup',
  effectScope: 'effectScope',
  getCurrentScope: 'getCurrentScope',
  onScopeDispose: 'onScopeDispose',
  onMounted: 'onMounted',
  onUnmounted: 'onUnmounted',
  onUpdated: 'onUpdated',
  onBeforeMount: 'onBeforeMount',
  onBeforeUnmount: 'onBeforeUnmount',
  onBeforeUpdate: 'onBeforeUpdate',
  onActivated: 'onActivated',
  onDeactivated: 'onDeactivated',
  onLoad: 'onLoad',
  onErrorCaptured: 'onErrorCaptured',
  onRenderTracked: 'onRenderTracked',
  onRenderTriggered: 'onRenderTriggered',
  onServerPrefetch: 'onServerPrefetch',
  nextTick: 'nextTick',
  
  // 组件通信
  provide: 'provide',
  inject: 'inject',
  useSlots: 'useSlots',
  useAttrs: 'useAttrs',
  
  // 模板引用
  templateRef: 'templateRef',
  getCurrentInstance: 'getCurrentInstance'
} as const

/**
 * Vue 指令映射
 */
export const VUE_DIRECTIVE_MAP = {
  'v-if': 'wx:if',
  'v-else-if': 'wx:elif',
  'v-else': 'wx:else',
  'v-for': 'wx:for',
  'v-show': 'hidden',
  'v-model': 'model:value',
  '@click': 'bind:tap',
  '@tap': 'bind:tap',
  '@input': 'bind:input',
  '@change': 'bind:change',
  '@focus': 'bind:focus',
  '@blur': 'bind:blur',
  '@submit': 'bind:submit',
  '@reset': 'bind:reset',
  '@touchstart': 'bind:touchstart',
  '@touchmove': 'bind:touchmove',
  '@touchend': 'bind:touchend',
  '@touchcancel': 'bind:touchcancel',
  '@longtap': 'bind:longtap',
  '@longpress': 'bind:longpress'
} as const

/**
 * Vue 生命周期到小程序生命周期映射
 */
export const LIFECYCLE_MAP = {
  // 组件生命周期
  onBeforeMount: 'created',
  onMounted: 'ready',
  onBeforeUpdate: 'beforeUpdate',
  onUpdated: 'updated',
  onBeforeUnmount: 'detached',
  onUnmounted: 'detached',
  onActivated: 'pageLifetimes.show',
  onDeactivated: 'pageLifetimes.hide',
  
  // 页面生命周期
  onLoad: 'onLoad',
  onShow: 'onShow',
  onReady: 'onReady',
  onHide: 'onHide',
  onUnload: 'onUnload',
  onPullDownRefresh: 'onPullDownRefresh',
  onReachBottom: 'onReachBottom',
  onShareAppMessage: 'onShareAppMessage',
  onShareTimeline: 'onShareTimeline',
  onPageScroll: 'onPageScroll',
  onResize: 'onResize',
  onTabItemTap: 'onTabItemTap',
  onAddToFavorites: 'onAddToFavorites',
  onSaveExitState: 'onSaveExitState'
} as const

/** 原生 Page 生命周期及分享钩子 */
export const NATIVE_PAGE_LIFECYCLE_HOOKS = new Set<string>([
  'onLoad',
  'onShow',
  'onReady',
  'onHide',
  'onUnload',
  'onPullDownRefresh',
  'onReachBottom',
  'onShareAppMessage',
  'onShareTimeline',
  'onPageScroll',
  'onResize',
  'onTabItemTap',
  'onAddToFavorites',
  'onSaveExitState'
])

/** 需要保留原生返回值语义的页面钩子 */
export const NATIVE_RETURN_VALUE_PAGE_HOOKS = new Set<string>([
  'onShareAppMessage',
  'onShareTimeline',
  'onAddToFavorites',
  'onSaveExitState'
])

/**
 * Props 类型定义
 */
export interface PropDefinition {
  type: string
  default?: unknown
  required?: boolean
  validator?: Function
}

/**
 * Emit 事件定义
 */
export interface EmitDefinition {
  name: string
  payload?: unknown[]
}

/**
 * 计算属性定义
 */
export interface ComputedDefinition {
  getter: string
  setter?: string
  dependencies: string[]
}

/**
 * 监听器定义
 */
export interface WatchDefinition {
  source: string
  callback: string
  options: {
    immediate?: boolean
    deep?: boolean
    flush?: 'pre' | 'post' | 'sync'
  }
}

/**
 * 响应式数据定义
 */
export interface ReactiveDefinition {
  type: 'ref' | 'reactive' | 'computed'
  value: unknown
  reactive: boolean
}

/**
 * 组件选项
 */
export interface ComponentOptions {
  name?: string
  props?: Record<string, PropDefinition>
  emits?: EmitDefinition[]
  data?: Record<string, unknown>
  computed?: Record<string, ComputedDefinition>
  watch?: Record<string, WatchDefinition>
  methods?: Record<string, Function>
  lifecycle?: Record<string, string>
  components?: Record<string, string>
  expose?: string[]
}
