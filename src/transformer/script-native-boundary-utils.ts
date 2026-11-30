/**
 * ScriptTransformer Native-first 边界处理工具。
 */

import type { MacroCall, VariableInfo } from '@/parser/script-parser.js'
import { readInitializerRecord, readInitializerString } from './script-value-utils.js'
import type { TransformContext } from '@/types/index.js'
import {
  createDefineExposeDegradeRecord,
  createDefineOptionsDegradeRecord,
  createDefineSlotsDegradeRecord,
  createProvideInjectDegradeRecord,
  createUseIdNativeRecord,
  createUseTemplateRefDegradeRecord,
  createWatcherDegradeRecord,
  generateUseIdComponentInitCode,
  getUseIdEntries,
  logger,
  mergeUseTemplateRefDegradeRecord
} from '@/utils/index.js'
import { appendLifecycleCode } from './script-transformer-utils.js'

/**
 * 将 defineExpose 标记为原生小程序目标降级记录。
 */
export function applyDefineExposeMacro(macroCall: MacroCall, context: TransformContext): void {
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

  if (context.defineOptions.unsupported) logger.warn(`defineOptions 已在原生小程序目标下降级: ${context.filename}`)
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

/**
 * 将 useTemplateRef 变量标记为原生小程序目标降级记录。
 */
export function applyUseTemplateRefVariable(variable: VariableInfo, context: TransformContext): void {
  const refInfo = readInitializerRecord(variable.init)
  const previousRefs = Array.isArray(context.templateRefs?.refs) ? context.templateRefs!.refs : []
  const record = createUseTemplateRefDegradeRecord(readInitializerString(refInfo.ref), readInitializerString(refInfo.variable) || variable.name, previousRefs)
  context.templateRefs = mergeUseTemplateRefDegradeRecord(context.templateRefs, record)

  logger.warn(`useTemplateRef 已在原生小程序目标下降级: ${context.filename}`)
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
