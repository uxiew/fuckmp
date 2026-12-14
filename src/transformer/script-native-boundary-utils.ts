/**
 * ScriptTransformer Native-first 边界处理工具。
 */

import type { MacroCall, VariableInfo } from '@/parser/script-parser.js'
import * as t from '@babel/types'
import { getStaticPropertyKey } from '@/parser/script-static-value.js'
import { nativeExposedModelCalls } from '@/parser/script-native-expose.js'
import { transformedModelBindings } from '@/parser/script-macro-utils.js'
import { readInitializerRecord, readInitializerString } from './script-value-utils.js'
import type { TransformContext } from '@/types/index.js'
import {
  createDefineExposeDegradeRecord,
  createDefineOptionsDegradeRecord,
  createDefineSlotsDegradeRecord,
  createProvideInjectDegradeRecord,
  createUseIdNativeRecord,
  createWatcherDegradeRecord,
  generateUseIdComponentInitCode,
  getUseIdEntries,
  logger
} from '@/utils/index.js'
import { appendLifecycleCode } from './script-transformer-utils.js'

/**
 * 将 defineExpose 标记为原生小程序目标降级记录。
 */
export function applyDefineExposeMacro(macroCall: MacroCall, context: TransformContext): void {
  if (!context.isPage && !/(?:^|[/\\])app\.vue$/i.test(context.filename) && t.isObjectExpression(macroCall.runtimeArgument)) {
    context.expose.native = macroCall.runtimeArgument.properties.flatMap(property => {
      if (!t.isObjectProperty(property) || !t.isIdentifier(property.value)) return []
      const key = getStaticPropertyKey(property)
      const model = nativeExposedModelCalls.get(property)
      if (!model) return [[key, property.value.name]]
      const transformed = transformedModelBindings.get(model)
      if (transformed) return [[key, transformed]]
      const arg = model.arguments[0]
      return [[key, t.isStringLiteral(arg) ? arg.value : 'modelValue', true]]
    })
    return
  }
  const previousKeys = Array.isArray(context.expose?.keys) ? context.expose.keys : []
  context.expose = createDefineExposeDegradeRecord(macroCall.arguments?.[0], previousKeys)

  const line = Number.parseInt(macroCall.location, 10)
  ;(context.scriptWarnings ??= []).push({
    message: 'defineExpose 降级: 微信原生模板 ref 不提供 Vue 组件公开实例',
    ...(Number.isFinite(line) && { line })
  })
}

/**
 * 将 defineOptions 标记为原生小程序目标降级记录。
 */
export function applyDefineOptionsMacro(macroCall: MacroCall, context: TransformContext): void {
  const previousKeys = Array.isArray(context.defineOptions?.keys) ? context.defineOptions.keys : []
  context.defineOptions = createDefineOptionsDegradeRecord(macroCall.arguments?.[0], previousKeys)

  if (context.defineOptions.unsupported) {
    const line = Number.parseInt(macroCall.location, 10)
    const keys = Array.isArray(context.defineOptions.keys) ? context.defineOptions.keys.filter(key => key !== 'inheritAttrs') : []
    ;(context.scriptWarnings ??= []).push({
      message: `defineOptions 降级: 微信原生目标不支持${keys.length > 0 ? ` ${keys.join(', ')}` : '此宏配置'}`,
      ...(Number.isFinite(line) && { line })
    })
  }
}

/**
 * 将 watch/watchEffect/onWatcherCleanup 标记为原生小程序目标降级记录。
 */
export function applyWatcherMacro(macroCall: MacroCall, context: TransformContext): void {
  const previousApis = Array.isArray(context.watcherEffects?.apis) ? context.watcherEffects.apis : []
  context.watcherEffects = createWatcherDegradeRecord(macroCall.name, previousApis)
  recordMacroWarning(context, macroCall, 'watch/watchEffect 降级')
}

/**
 * 将 provide/inject 调用标记为原生小程序目标降级记录。
 */
export function applyProvideInjectMacro(macroCall: MacroCall, context: TransformContext): void {
  context.provideInject = createProvideInjectDegradeRecord(
    macroCall.name,
    String(macroCall.arguments?.[0] || ''),
    '',
    context.provideInject || {}
  )

  recordMacroWarning(context, macroCall, 'provide/inject 降级')
}

function recordMacroWarning(context: TransformContext, macroCall: MacroCall, label: string): void {
  const line = Number(macroCall.location?.split(':')[0])
  const warnings = context.scriptWarnings ??= []
  warnings.push({
    message: `${label}: ${macroCall.name}`,
    ...(Number.isInteger(line) && { line })
  })
}

export function applyUseTemplateRefVariable(variable: VariableInfo, context: TransformContext): void {
  const key = readInitializerString(readInitializerRecord(variable.init).ref)
  ;(context.nativeTemplateRefBindings ??= new Map()).set(variable.name, {
    ...(key !== undefined && { key }),
    ...(variable.line !== undefined && { line: variable.line })
  })
  context.reactiveVariables?.set(variable.name, { name: variable.name, type: 'ref', initialValue: null, shallowRef: true })
}

/**
 * 将 useId 变量编译为原生 data 中的稳定 id。
 */
export function applyUseIdVariable(variable: VariableInfo, context: TransformContext): void {
  const variableName = readInitializerString(readInitializerRecord(variable.init).variable) || variable.name
  const previousIds = getUseIdEntries(context.useIds || {})
  context.useIds = createUseIdNativeRecord(context.filename, variableName, previousIds)

  const entry = getUseIdEntries(context.useIds)
    .find(item => item.variable === variableName)
  if (!entry) {
    return
  }

  context.data[variableName] = entry.baseId

  if (!context.isPage) {
    appendLifecycleCode(context, 'attached', generateUseIdComponentInitCode(entry))
  }

  logger.info(`useId 已编译为原生小程序稳定 id: ${context.filename}`)
}

/**
 * 将 inject 变量标记为原生小程序目标降级记录并避免落入 data。
 */
export function applyInjectVariable(variable: VariableInfo, context: TransformContext): void {
  context.provideInject = createProvideInjectDegradeRecord(
    'inject',
    String(readInitializerRecord(variable.init).key || ''),
    readInitializerString(readInitializerRecord(variable.init).variable) || variable.name,
    context.provideInject || {}
  )

  logger.warn(`inject 已在原生小程序目标下降级: ${context.filename}`)
}

/**
 * 将 defineSlots 类型宏擦除为原生小程序目标降级记录。
 */
export function applyDefineSlotsVariable(variable: VariableInfo, context: TransformContext): void {
  context.defineSlots = createDefineSlotsDegradeRecord(readInitializerString(readInitializerRecord(variable.init).variable) || variable.name)
  logger.warn(`defineSlots 已在原生小程序目标下降级: ${context.filename}`)
}
