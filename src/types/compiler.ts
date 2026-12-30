/**
 * 编译器核心类型定义
 */

import type { SFCDescriptor } from '@vue/compiler-sfc'
import type { Node as BabelNode } from '@babel/types'

/**
 * 编译器选项配置
 */
export interface CompilerOptions {
  /** 输入目录 */
  input: string
  /** 输出目录 */
  output: string
  /** 编译模式 */
  mode: CompileMode
  /** 小程序 AppID */
  appId: string
  /** 框架版本 */
  framework: 'vue3'
  /** 显式指定的配置文件路径（供 UserConfigManager 同步读取应用/页面/项目级配置） */
  configPath?: string
  css?: { pxToRpx?: boolean }
  /** 功能特性配置 */
  features: {
    /** 支持 <script setup> */
    scriptSetup: boolean
    /** 支持 SCSS */
    scss: boolean
    /** 支持 TypeScript */
    typescript: boolean
    /** 支持组合式 API */
    compositionApi: boolean
    /** 支持 emits */
    emits: boolean
    /** 支持插槽 */
    slots: boolean
    /** 支持 provide/inject */
    provide: boolean
  }
  /** 优化配置 */
  optimization: {
    /** 代码压缩 */
    minify: boolean
    /** Tree Shaking */
    treeshaking: boolean
    /** Source Map */
    sourcemap: boolean
    /** 增量编译 */
    incremental: boolean
  }
  /** 代码注入控制配置 */
  injection: {
    /** 是否启用纯净模式（不自动注入任何代码） */
    pureMode: boolean
    /** 页面功能注入控制 */
    page: {
      /** 是否自动注入分享到好友功能 */
      shareAppMessage: boolean
      /** 是否自动注入分享到朋友圈功能 */
      shareTimeline: boolean
      /** 是否自动注入加载状态UI */
      loadingState: boolean
      /** 是否自动注入下拉刷新功能 */
      pullDownRefresh: boolean
      /** 是否自动注入上拉加载更多功能 */
      reachBottom: boolean
      /** 是否自动注入基础页面样式 */
      baseStyles: boolean
      /** 是否自动注入通用事件处理器 */
      eventHandlers: boolean
    }
    /** 组件功能注入控制 */
    component: {
      /** 是否自动注入输入处理器 */
      inputHandlers: boolean
      /** 是否自动注入事件处理器 */
      eventHandlers: boolean
    }
    /** 响应式系统注入控制 */
    reactivity: {
      /** 是否自动注入额外的响应式辅助方法（核心方法始终生成） */
      extraHelpers: boolean
    }
  }
}

/**
 * 解析结果
 */
export interface ParseResult {
  /** 文件路径 */
  filename: string
  /** SFC 描述符 */
  descriptor: SFCDescriptor
  wxsDeclarations?: import('@/parser/wxs-declarations.js').WxsDeclaration[]
  /** 模板内容 */
  template?: {
    content: string
    lang?: string
    scoped?: boolean
  } | undefined
  /** 脚本内容 */
  script?: {
    content: string
    lang?: string
    setup?: boolean
  } | undefined
  /** 样式内容 */
  styles: Array<{
    content: string
    lang?: string
    scoped?: boolean
    module?: boolean | string
    preserveVariables?: true
  }>
  /** 自定义块 */
  customBlocks: Array<{
    type: string
    content: string
    attrs: Record<string, string | true>
  }>
}

/**
 * 响应式变量信息
 */
export interface ReactiveVariableInfo {
  /** 变量名 */
  name: string
  /** 响应式类型 */
  type: 'ref' | 'reactive' | 'computed'
  shallowRef?: true
  customRef?: true
  shallowReactive?: true
  sharedKey?: string
  /** 初始值 */
  initialValue: unknown
}

export type TransformProp = { type?: unknown; declaredModelType?: Function; default?: unknown; required?: boolean; stringLiterals?: string[] } | Function

/**
 * 转换上下文
 */
/** provide 对象字面量的单个成员 */
export interface NativeProvideMember {
  name: string
  /** ref：以只读 ref 形式暴露；data：直接读取 data 镜像；static：编译期常量；function：组件方法 */
  kind: 'ref' | 'data' | 'static' | 'function'
  expression: string
  staticValue?: unknown
}

export type NativeHostStyleSpec =
  | { kind: 'static'; css: string }
  | { kind: 'expr'; source: string }

export interface TransformContext {
  uiBindings?: ReadonlyMap<string, import('@/transformer/ui/contract.js').UiComponent | null>
  uiInputRoot?: string
  /** 文件名 */
  filename: string
  /** 是否为页面组件 */
  isPage: boolean
  /** 是否使用了 scoped 样式 */
  hasScoped: boolean
  /** Props 定义 */
  props: Record<string, TransformProp>
  /** Emits 定义 */
  emits: string[]
  /** 暴露的方法 */
  expose: Record<string, unknown>
  sourcePath?: string
  /** 原生目标下降级的 defineOptions 选项 */
  defineOptions?: Record<string, unknown>
  /** 原生自定义组件在调用点 `<n-*>` 宿主节点上的声明式样式 */
  nativeHostStyle?: NativeHostStyleSpec
  nativeFallthrough?: { props: Record<string, TransformProp>; methods: Record<string, string>; externalClasses: string[] }
  nativeAttrs?: import('@/parser/script-native-attrs.js').NativeAttrsReads
  nativeSlots?: import('@/parser/script-native-attrs.js').NativeSlotsReads
  hasNativeSlotPresence?: boolean
  /** 原生目标下降级的 defineSlots 类型宏 */
  defineSlots?: Record<string, unknown>
  /** 原生目标下降级的 watcher 副作用 API */
  watcherEffects?: Record<string, unknown>
  nativeWatcherEntries?: string
  scriptWarnings?: Array<{ message: string; line?: number }>
  /** 原生目标下降级的模板引用 */
  templateRefs?: Record<string, unknown> & { refs?: string[]; variables?: string[] }
  nativeTemplateRefBindings?: Map<string, { key?: string; line?: number }>
  /** 原生目标下编译为稳定 data id 的 useId 调用 */
  useIds?: Record<string, unknown>
  /** 原生目标下降级的 provide/inject 调用 */
  provideInject?: Record<string, unknown>
  readonlyProvideKeys?: ReadonlyMap<string, 'r' | 's' | undefined>
  injectedMemberWrites?: Array<{ packetKey: string; variable: string; line: number; depth: number }>
  injectedValueWrites?: Array<{ key: string; packetKey: string; line: number }>
  /** 静态父子组件范围映射的 provide 声明 */
  providedValues?: Record<string, {
    key: string
    packetKey: string
    valueKind: 'reactive' | 'static' | 'function' | 'object'
    nonRef?: true
    readonlyRef?: 'r' | 's'
    packetExpression?: string
    expression: string
    staticValue?: unknown
    members?: NativeProvideMember[]
  }>
  /** 静态父子组件范围映射的 inject 声明 */
  injectedValues?: Record<string, {
    key: string
    variable: string
    packetKey: string
    isPage: boolean
    defaultValue?: SetupStaticValue
    defaultGetter?: string
  }>
  /** 原生目标下降级的模板能力 */
  templateUnsupported?: Record<string, unknown> & { capabilities?: string[]; locations?: Array<{ capability: string; line: number }> }
  templateWxsModules?: ReadonlySet<string>
  templateWxsWarnings?: Array<{ line: number; message: string }>
  _needsWxsHelpers?: boolean
  /** 响应式数据 */
  data: Record<string, unknown>
  setupInitializers?: Map<string, SetupInitializer>
  /** 方法定义 */
  methods: Record<string, unknown>
  /** 计算属性 */
  computed: Record<string, { getter?: string; setter?: string; dependencies?: string[] | null }>
  /** 监听器 */
  watch: Record<string, unknown>
  /** 生命周期钩子 */
  lifecycle: Record<string, string>
  /** 导入的模块 */
  imports: Set<string>
  /** 使用的组件 */
  components: Map<string, string>
  /** 导入的样式文件 */
  styleImports?: string[]
  /** 响应式变量信息 */
  reactiveVariables?: Map<string, ReactiveVariableInfo>
  /** props 解构局部名到原始 prop 名的映射 */
  propAliases?: Map<string, string>
  /** defineProps 返回值变量名，用于把 props.xxx 静态映射为原生 property 访问 */
  propNamespaces?: Set<string>
  /** 当前正在处理的模板元素 */
  currentElement?: {
    tagName?: string
  }
  /** 模板转换插件扩展状态 */
  template?: {
    slots?: Record<string, unknown>
    [key: string]: unknown
  }
  /** provide/inject 插件扩展状态 */
  di?: {
    providers?: Record<string, unknown>
    injectors?: Record<string, unknown>
    [key: string]: unknown
  }
}

export type SetupStaticValue = null | string | number | boolean | SetupStaticValue[] | { [key: string]: SetupStaticValue }

export type SetupInitializer =
  | { kind: 'static'; value: SetupStaticValue | undefined; writable?: true }
  | { kind: 'deferred'; expression: string; writable?: true }
  | { kind: 'unsupported'; reason: string; line?: number }

/**
 * 生成结果
 */
export interface GenerateResult {
  /** JavaScript 代码 */
  js: string
  /** JSON 配置 */
  json: Record<string, unknown>
  /** WXML 模板 */
  wxml: string
  /** WXSS 样式 */
  wxss: string
  /** Source Map */
  sourceMap?: string
}

/**
 * 编译结果
 */
export interface CompileResult {
  /** 编译成功的文件 */
  success: string[]
  /** 编译失败的文件 */
  errors: Array<{
    file: string
    line?: number
    message: string
    stack?: string
  }>
  warnings: Array<{ file: string; message: string; line?: number }>
  /** 编译统计 */
  stats: {
    /** 总文件数 */
    total: number
    /** 成功数 */
    success: number
    /** 失败数 */
    failed: number
    /** 编译时间 */
    duration: number
  }
}

/**
 * Babel AST 节点类型
 */
export type BabelASTNode = BabelNode

/**
 * 宏处理器类型
 */
export type MacroHandler = (node: BabelASTNode, context: TransformContext) => unknown

/**
 * 指令转换器类型
 */
export type DirectiveTransformer<Node = unknown, Directive = unknown> = (node: Node, directive: Directive) => Record<string, unknown>

/**
 * 文件类型
 */
export type FileType = 'page' | 'component' | 'app'

/**
 * 编译模式
 */
export type CompileMode = 'development' | 'production'

/**
 * 日志级别
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
