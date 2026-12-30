/**
 * 小程序 Page / Component / App options 生成器。
 */

import { ObjectLiteralSerializer } from './object-serializer'
import { ExecutableOptionValue, LiteralOptionValue, convertArrowFunctionToRegular } from './object-serializer-utils.js'
import type { ReactiveVariableInfo, TransformContext } from '@/types/compiler.js'
import type { TemplateTransformResult } from '@/transformer/index.js'
import { slotPresenceProperty } from '@/transformer/vue-template-slot-fallback.js'
import {
  createComputedOptions,
  createLifecycleOptions,
  createPropertyOptions,
  createWatcherOptions,
  filterInvalidOptions
} from './code-generator-utils'
import {
  generateComponentEmitMethods,
  generateComputedRuntimeMethods,
  generateNativeTemplateHandlers
} from './native-template-handler-generator'

type SetupContext = Partial<Pick<TransformContext,
  'data' | 'methods' | 'computed' | 'watch' | 'lifecycle' | 'props' | 'emits' | 'reactiveVariables' | 'setupInitializers' | 'nativeWatcherEntries' |
  'nativeFallthrough' | 'providedValues' | 'injectedValues' | 'nativeTemplateRefBindings' | 'expose' | 'sourcePath' | 'hasNativeSlotPresence' | 'nativeSlots'
>>

/**
 * 生成小程序 options 对象字面量字符串。
 */
export class MiniProgramOptionsGenerator {
  private serializer: ObjectLiteralSerializer

  constructor(serializer: ObjectLiteralSerializer = new ObjectLiteralSerializer()) {
    this.serializer = serializer
  }

  /**
   * 生成应用选项对象。
   */
  generateAppOptions(context: SetupContext | undefined): string {
    if (!context) {
      return '{}'
    }

    const options: Record<string, unknown> = {
      // Vue 组件数据
      data: this.generateDataFunction(context.data),

      // Vue 组件方法
      ...this.generateMethods(context.methods),
      ...createWatcherEntryOptions(context),

      // Vue 计算属性
      ...createComputedOptions(context.computed),

      // Vue 监听器
      ...createWatcherOptions(context.watch),

      // Vue 生命周期
      ...createAppLifecycleOptions(context.lifecycle)
    }

    const setup = serializeSetupVariables(context)
    const hasProvidedValues = Boolean(context.providedValues && Object.keys(context.providedValues).length)
    if (hasProvidedValues && setup.some(variable => variable.type === 'computed')) {
      Object.assign(options, generateComputedRuntimeMethods(context.computed))
    }
    if (setup.length && (setup.some(variable => 'initialize' in variable || variable.type === 'templateRef' || variable.type === 'writableData') ||
      context.nativeWatcherEntries || hasProvidedValues)) {
      options._reactiveVariables = setup
    }
    Object.assign(options, createProvideRelationOptions(context, false))
    return this.serializer.stringifyWithFunctions(filterInvalidOptions(options))
  }

  /**
   * 生成页面选项对象。
   */
  generatePageOptions(context: SetupContext | undefined, config: Record<string, unknown> | null, templateResult?: TemplateTransformResult): string {
    const options: Record<string, unknown> = {}

    if (context) {
      Object.assign(options, {
        // Vue 组件数据
        data: this.generateDataFunction(context.data),

        // Vue 组件方法（页面方法直接放在根级别）
        ...this.generateMethods(context.methods, templateResult),
        ...context.nativeFallthrough?.methods,
        ...createWatcherEntryOptions(context),

        // 模板派生事件处理器
        ...generateNativeTemplateHandlers(templateResult),

        // Vue 计算属性
        ...generateComputedRuntimeMethods(context.computed),

        // Vue 监听器
        ...createWatcherOptions(context.watch),

        // Vue 生命周期
        ...createLifecycleOptions(context.lifecycle)
      })

      const setup = serializeSetupVariables(context, templateResult)
      if (setup.length) options._reactiveVariables = setup
      if (templateResult?.nativeTemplateRefs?.length) options._fmpTemplateRefs = templateResult.nativeTemplateRefs
      Object.assign(options, createProvideRelationOptions(context, false))
    }

    if (config) {
      Object.assign(options, config)
    }

    if (!context && !config) {
      return '{}'
    }

    return this.serializer.stringifyWithFunctions(filterInvalidOptions(options))
  }

  /**
   * 生成组件选项对象。
   */
  generateComponentOptions(context: SetupContext | undefined, config: null, templateResult?: TemplateTransformResult): string {
    void config

    if (!context) {
      return '{}'
    }

    const options: Record<string, unknown> = {
      // Vue 组件数据
      data: this.generateDataFunction(context.data),

      // Vue 组件属性
      properties: Object.fromEntries(Object.entries<{ type: string; value: unknown }>(
        createPropertyOptions({ ...context.props, ...context.nativeFallthrough?.props,
          ...((templateResult?.hasNativeSlotFallback || context.hasNativeSlotPresence || context.nativeSlots?.keys.size) &&
            { [slotPresenceProperty]: { type: Object, default: {} } })
        })
      ).map(([name, prop]) => [name, {
        type: new ExecutableOptionValue(prop.type),
        value: new LiteralOptionValue(prop.value)
      }])),

      // Vue 组件方法
      methods: {
        ...this.generateMethods(context.methods, templateResult),
        ...generateComponentEmitMethods(context.emits ?? []),
        ...generateNativeTemplateHandlers(templateResult),
        ...generateComputedRuntimeMethods(context.computed),
        ...context.nativeFallthrough?.methods,
        ...createWatcherEntryOptions(context)
      },

      // Vue 监听器
      ...createWatcherOptions(context.watch),

      // Vue 生命周期
      ...createLifecycleOptions(context.lifecycle)
    }

    // 如果模板中有 slot，启用多插槽支持
    if (templateResult?.wxml?.includes('<slot')) {
      options.options = { multipleSlots: true }
    }
    if (context.nativeFallthrough?.externalClasses.length) options.externalClasses = context.nativeFallthrough.externalClasses

    const setup = serializeSetupVariables(context, templateResult)
    if (setup.length) options._reactiveVariables = setup
    if (templateResult?.nativeTemplateRefs?.length) options._fmpTemplateRefs = templateResult.nativeTemplateRefs
    Object.assign(options, createProvideRelationOptions(context, true))
    if (Array.isArray(context.expose?.native)) {
      options.behaviors = ['wx://component-export']
      options.export = new ExecutableOptionValue(
        `function() { return __fmpComposition.exportComponent(this, ${JSON.stringify(context.expose.native)}, ${JSON.stringify(context.sourcePath ?? '<component>')}); }`)
    }

    return this.serializer.stringifyWithFunctions(options)
  }

  /**
   * 生成 data 初始化对象（使用确定性字符串字面量，避免依赖打包器改写 Function.prototype.toString 缩进）。
   */
  private generateDataFunction(data: Record<string, unknown> | undefined): LiteralOptionValue | ExecutableOptionValue {
    if (!data || Object.keys(data).length === 0) {
      return new ExecutableOptionValue('function() {\n            return {};\n          }')
    }

    return new LiteralOptionValue(data)
  }

  /**
   * 生成方法选项。
   */
  private generateMethods(methods: SetupContext['methods'], template?: TemplateTransformResult): Record<string, string> {
    if (!methods || Object.keys(methods).length === 0) {
      return {}
    }

    const result: Record<string, string> = {}
    Object.entries(methods).forEach(([name, method]) => {
      if (method && typeof method === 'object' && 'body' in method && typeof method.body === 'string') {
        result[name] = this.serializer.convertEventHandlerFunction(name, method.body, {
          singleParamSource: template?.customEventHandlers?.has(name) ? 'detail' :
            template?.datasetEventHandlers ? 'event' : 'dataset',
          datasetCall: template?.datasetEventHandlers?.has(name) ?? false
        })
      }
    })
    return result
  }
}

type SetupVariable = {
  name: string
  type: ReactiveVariableInfo['type'] | 'data' | 'writableData' | 'templateRef'
  shallowRef?: true
  customRef?: true
  shallowReactive?: true
  sharedKey?: string
  initialValue?: unknown
  initialize?: ExecutableOptionValue
}

function createWatcherEntryOptions(context: SetupContext): Record<string, ExecutableOptionValue> {
  return context.nativeWatcherEntries
    ? { _createWatcherEntries: new ExecutableOptionValue(context.nativeWatcherEntries) }
    : {}
}

function serializeSetupVariables(context: SetupContext, template?: TemplateTransformResult): SetupVariable[] {
  const remaining = new Map(context.reactiveVariables)
  const refNames = new Set([...context.nativeTemplateRefBindings?.keys() ?? [],
    ...template?.nativeTemplateRefs?.flatMap(ref => ref.names) ?? []])
  const setup: SetupVariable[] = []
  const appendStatic = (variable: ReactiveVariableInfo) => {
    setup.push(refNames.has(variable.name) ? { name: variable.name, type: 'templateRef' } : variable.type === 'computed' ? {
      ...variable, initialValue: typeof variable.initialValue === 'string'
        ? new ExecutableOptionValue(convertArrowFunctionToRegular(variable.initialValue))
        : variable.initialValue
    } :
      { ...variable, initialValue: new LiteralOptionValue(variable.initialValue) })
  }
  for (const [name, initializer] of context.setupInitializers ?? []) {
    const variable = remaining.get(name)
    remaining.delete(name)
    if (initializer.kind === 'deferred') {
      setup.push({
        name,
        type: variable?.type ?? (initializer.writable ? 'writableData' : 'data'),
        ...(variable?.shallowRef && { shallowRef: true }),
        ...(variable?.customRef && { customRef: true }),
        ...(variable?.shallowReactive && { shallowReactive: true }),
        initialize: new ExecutableOptionValue(`function() { return (${initializer.expression}); }`)
      })
    } else if (initializer.kind === 'static') {
      if (variable) appendStatic(variable)
      else if (initializer.writable) setup.push({
        name, type: 'writableData', initialValue: new LiteralOptionValue(initializer.value)
      })
    }
  }
  remaining.forEach(appendStatic)
  return setup
}


/**
 * 将已映射的小程序生命周期归一为 App 可调用选项。
 *
 * App 没有组件的 attached/ready；初始化和 onMounted 都在 onLaunch 同步运行。
 */
function createAppLifecycleOptions(lifecycle: SetupContext['lifecycle']): ReturnType<typeof createLifecycleOptions> {
  const options = createLifecycleOptions(lifecycle)
  const { attached, ready, ...lifetimes } = options.lifetimes ?? {}

  if (!attached && !ready) {
    return options
  }

  const normalized = { ...options }

  if (Object.keys(lifetimes).length > 0) {
    normalized.lifetimes = lifetimes
  } else {
    delete normalized.lifetimes
  }

  normalized.onLaunch = mergeLifecycleFunctionStrings(attached, ready, normalized.onLaunch)
  return normalized
}

/** 合并两个生命周期函数字符串，保持 App onLaunch 原生可调用。 */
function mergeLifecycleFunctionStrings(...hooks: Array<string | undefined>): string {
  const bodies = hooks
    .filter((value): value is string => Boolean(value && value.trim()))
    .map(extractFunctionBody)
    .filter(Boolean)

  return `function(options) {
    ${bodies.join('\n    ')}
  }`
}

function extractFunctionBody(functionString: string): string {
  const match = functionString.match(/^function\s*\([^)]*\)\s*\{([\s\S]*)\}$/)
  return (match?.[1] || functionString).trim()
}

/**
 * provide/inject 的原生关系键。运行时据此为组件注册 behaviors + relations（ancestor/descendant），
 * 页面只用 provide 键在 setData 后通知已订阅的注入方。
 */
function createProvideRelationOptions(context: SetupContext, component: boolean): Record<string, LiteralOptionValue> {
  const options: Record<string, LiteralOptionValue> = {}
  const provideKeys = Object.values(context.providedValues ?? {}).map(item => item.packetKey)
  if (provideKeys.length) options._fmpProvideKeys = new LiteralOptionValue(provideKeys)
  if (component) {
    const injectKeys = Array.from(new Set(Object.values(context.injectedValues ?? {}).map(item => item.packetKey)))
    if (injectKeys.length) options._fmpInjectKeys = new LiteralOptionValue(injectKeys)
  }
  return options
}
