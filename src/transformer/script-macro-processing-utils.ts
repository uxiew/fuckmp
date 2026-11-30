/**
 * Script macro processing helpers.
 */

import type { ScriptParseResult, MacroCall } from '@/parser/index.js'
import type { CallExpression, Identifier } from '@babel/types'
import type { TransformContext } from '@/types/index.js'
import {
  applyDefineExposeMacro,
  applyDefineOptionsMacro,
  applyProvideInjectMacro,
  applyWatcherMacro
} from './script-native-boundary-utils.js'
import { resolveTypeReferenceParameters, type MacroTypeParameters } from './type-reference-resolver.js'
import { createLiteralNodeFromValue } from './script-value-utils.js'
import { mergePropDefaults } from './script-transformer-utils.js'

export interface ScriptMacroHandlerNode {
  type: 'CallExpression'
  callee: Identifier
  arguments: CallExpression['arguments']
  typeParameters?: MacroTypeParameters
}

export type ScriptMacroHandler = (node: ScriptMacroHandlerNode, context: TransformContext) => unknown

export type ScriptMacroErrorHandler = (macroName: string, error: unknown) => void

/**
 * 按 ScriptTransformer 旧顺序处理解析出的宏调用。
 */
export function processScriptMacros(
  parseResult: ScriptParseResult,
  context: TransformContext,
  macroHandlers: Map<string, ScriptMacroHandler>,
  onMacroError?: ScriptMacroErrorHandler
): Set<string> {
  const handledMacros = new Set<string>()
  parseResult.macros?.forEach((macroCalls, macroName) => {
    if (processNativeBoundaryMacro(macroName, macroCalls, context)) {
      handledMacros.add(macroName)
      return
    }

    const handler = macroHandlers.get(macroName)
    if (!handler) {
      return
    }

    macroCalls.forEach(macroCall => {
      try {
        handler(createMacroHandlerNode(macroName, macroCall, parseResult, context), context)
        handledMacros.add(macroName)
      } catch (error) {
        onMacroError?.(macroName, error)
      }
    })
  })
  for (const call of parseResult.macros?.get('withDefaults') ?? []) {
    if (!call.propDefaults) continue
    mergePropDefaults(call.propDefaults, context)
    handledMacros.add('withDefaults')
  }
  return handledMacros
}

/**
 * 构造普通宏处理器消费的旧 CallExpression 节点。
 */
export function createMacroHandlerNode(
  macroName: string,
  macroCall: MacroCall,
  parseResult: ScriptParseResult,
  context: TransformContext
): ScriptMacroHandlerNode {
  return {
    type: 'CallExpression',
    callee: { type: 'Identifier', name: macroName },
    arguments: macroCall.runtimeArgument
      ? [macroCall.runtimeArgument]
      : macroCall.arguments.map(arg => createLiteralNodeFromValue(arg)),
    typeParameters: shouldResolveTypeParameters(macroName)
      ? resolveTypeReferenceParameters(macroCall.typeParameters, parseResult, context.filename)
      : macroCall.typeParameters
  }
}

function processNativeBoundaryMacro(
  macroName: string,
  macroCalls: MacroCall[],
  context: TransformContext
): boolean {
  if (macroName === 'defineExpose') {
    macroCalls.forEach(macroCall => applyDefineExposeMacro(macroCall, context))
    return true
  }

  if (macroName === 'defineOptions') {
    macroCalls.forEach(macroCall => applyDefineOptionsMacro(macroCall, context))
    return true
  }

  if (['watch', 'watchEffect', 'watchPostEffect', 'watchSyncEffect', 'onWatcherCleanup'].includes(macroName)) {
    macroCalls.forEach(macroCall => applyWatcherMacro(macroCall, context))
    return true
  }

  if (['provide', 'inject'].includes(macroName)) {
    macroCalls.forEach(macroCall => applyProvideInjectMacro(macroCall, context))
    return true
  }

  return false
}

function shouldResolveTypeParameters(macroName: string): boolean {
  return ['defineProps', 'defineEmits'].includes(macroName)
}
