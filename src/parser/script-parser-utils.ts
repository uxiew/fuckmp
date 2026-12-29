/**
 * Script parser AST 信息构造工具。
 */

import { isArrowFunctionExpression, isFunctionExpression, type CallExpression, type ExportDefaultDeclaration, type ExportNamedDeclaration, type FunctionDeclaration, type ImportDeclaration, type VariableDeclarator } from '@babel/types'
import { NATIVE_PAGE_LIFECYCLE_HOOKS, VUE3_MACROS } from '@/types/index.js'
import { isCallExpression, isIdentifier } from '@/utils/index.js'
import { extractArgumentValue, generateCodeString } from './script-codegen-utils.js'
import { readStaticScriptValue } from './script-static-value.js'
import { NativeFunctionCodegenError, printNativeFunction } from './native-function-codegen.js'
import { readNativeComputed } from './script-native-computed.js'
import { nativeExposeArguments } from './script-native-expose.js'
import { loweredComposableApis } from './script-binding-utils.js'
import { ComposableCodegenError, loweredLifecycleHooks, loweredSharedState } from './script-composable-utils.js'
import {
  extractDefineModelInfo,
  extractDefinePropsDestructureInfo,
  extractUseTemplateRefInfo,
  extractWithDefaultsInfo,
  getArrayPatternFirstIdentifier
} from './script-macro-utils.js'
import type {
  ExportInfo,
  FunctionInfo,
  ImportInfo,
  MacroCall,
  ScriptParseResult,
  ScriptVariableInitializer,
  VariableInfo
} from './script-parser.js'

export type VariableDeclarationKind = 'const' | 'let' | 'var'
export type ScriptParserContext = Pick<ScriptParseResult, 'variables' | 'filename'>

/** 根据 import declaration 构造 parser 的导入信息。 */
export function createImportInfo(node: ImportDeclaration): ImportInfo {
  const source = node.source.value
  const importInfo: ImportInfo = {
    source,
    specifiers: [],
    isVue: source === 'vue',
    isComponent: source.endsWith('.vue'),
    isStyle: source.endsWith('.scss') || source.endsWith('.sass') || source.endsWith('.css')
  }

  node.specifiers.forEach(spec => {
    if (spec.type === 'ImportDefaultSpecifier') {
      importInfo.specifiers.push({
        type: 'default',
        local: spec.local.name,
        ...(node.importKind === 'type' && { typeOnly: true as const })
      })
    } else if (spec.type === 'ImportSpecifier') {
      importInfo.specifiers.push({
        type: 'named',
        imported: isIdentifier(spec.imported) ? spec.imported.name : spec.imported.value,
        local: spec.local.name
      })
    } else if (spec.type === 'ImportNamespaceSpecifier') {
      importInfo.specifiers.push({
        type: 'namespace',
        local: spec.local.name
      })
    }
  })

  return importInfo
}

/** 根据 call expression 构造 Vue 编译宏调用信息。 */
export function createVueMacroCall(
  node: CallExpression,
  variables: ScriptParserContext['variables'],
  calleeName = isIdentifier(node.callee) ? node.callee.name : null,
  filename?: string
): MacroCall | undefined {
  if (!calleeName || (!Object.values(VUE3_MACROS).some(name => name === calleeName) &&
    !NATIVE_PAGE_LIFECYCLE_HOOKS.has(calleeName) &&
    !loweredComposableApis.has(node))) {
    return undefined
  }

  const exposeArgument = nativeExposeArguments.get(node)
  return {
    name: calleeName,
    arguments: node.arguments.map(arg => {
      if (!filename || (!isArrowFunctionExpression(arg) && !isFunctionExpression(arg))) return extractArgumentValue(arg, variables)
      if (!loweredLifecycleHooks.has(node)) return printNativeFunction(arg, filename, calleeName === 'computed')
      try {
        return `(${printNativeFunction(arg, filename)}).call(this, ...arguments);`
      } catch (error) {
        if (!(error instanceof NativeFunctionCodegenError)) throw error
        throw new ComposableCodegenError(filename, node, `生命周期回调不受支持：${error.detail}`, error)
      }
    }),
    location: node.loc ? `${node.loc.start.line}:${node.loc.start.column}` : 'unknown',
    typeParameters: node.typeParameters,
    ...((calleeName === 'defineProps' || calleeName === 'defineOptions') && node.arguments[0] && { runtimeArgument: node.arguments[0] }),
    ...(calleeName === 'defineExpose' && exposeArgument && { runtimeArgument: exposeArgument }),
    ...(calleeName === 'withDefaults' && { propDefaults: extractWithDefaultsInfo(node, { variables }).defaults })
  }
}

/** 根据 variable declarator 构造 parser 的变量信息。 */
export function createVariableInfoFromDeclarator(
  declarator: VariableDeclarator,
  kind: VariableDeclarationKind,
  result: ScriptParserContext,
  calleeName = declarator.init && isCallExpression(declarator.init) && isIdentifier(declarator.init.callee)
    ? declarator.init.callee.name
    : null
): VariableInfo | undefined {
  if (declarator.id.type === 'ObjectPattern' &&
    declarator.init &&
    isCallExpression(declarator.init) &&
    calleeName === 'defineProps') {
    const name = `__definePropsDestructure_${result.variables.size}`
    return {
      name,
      type: kind,
      init: extractDefinePropsDestructureInfo(declarator.id, result),
      isReactive: false,
      macroType: 'definePropsDestructure'
    }
  }

  if (declarator.id.type === 'ArrayPattern' &&
    declarator.init &&
    isCallExpression(declarator.init) &&
    calleeName === 'defineModel') {
    const modelVariableName = getArrayPatternFirstIdentifier(declarator.id)
    if (!modelVariableName) {
      return undefined
    }
    const modifiers = declarator.id.elements[1]

    return {
      name: modelVariableName,
      type: kind,
      init: {
        ...extractDefineModelInfo(declarator.init, modelVariableName, result),
        ...(modifiers?.type === 'Identifier' && { modifiers: modifiers.name })
      },
      isReactive: false,
      macroType: 'defineModel',
      ...(declarator.loc?.start.line !== undefined && { line: declarator.loc.start.line })
    }
  }

  if (declarator.id.type !== 'Identifier') {
    return undefined
  }

  const name = declarator.id.name
  const nativeComputed = calleeName === 'computed' && declarator.init && isCallExpression(declarator.init) && result.filename
    ? readNativeComputed(declarator.init, result.filename)
    : undefined
  const macroInit = nativeComputed
    ? { initValue: nativeComputed.getter, isReactive: true, macroType: 'computed' }
    : createMacroVariableInit(declarator.init, name, result, calleeName)
  const initializer = declarator.init
  const sharedKey = initializer && isCallExpression(initializer) ? loweredSharedState.get(initializer) : undefined
  const staticInitializer = initializer && isCallExpression(initializer)
    ? calleeName === 'ref' || calleeName === 'reactive' ? readStaticScriptValue(initializer.arguments[0]) : undefined
    : readStaticScriptValue(initializer)
  return {
    name,
    type: kind,
    init: macroInit.initValue,
    ...(calleeName === 'customRef' && { customRef: true }),
    ...(sharedKey && { sharedKey }),
    ...((calleeName === 'computed' || calleeName === 'useTemplateRef' || calleeName === 'defineModel') && declarator.loc && { line: declarator.loc.start.line }),
    ...(nativeComputed?.setter !== undefined && { computedSetter: nativeComputed.setter }),
    ...(nativeComputed?.warning !== undefined && { computedWarning: nativeComputed.warning }),
    ...(typeof staticInitializer === 'string' && { literalStringInitializer: staticInitializer }),
    isReactive: macroInit.isReactive,
    ...(macroInit.macroType && { macroType: macroInit.macroType })
  }
}

/** 根据函数声明构造 parser 的函数信息。 */
export function createFunctionInfo(node: FunctionDeclaration, variables?: ScriptParserContext['variables'], filename?: string): FunctionInfo | undefined {
  if (!node.id || !isIdentifier(node.id)) {
    return undefined
  }

  return {
    name: node.id.name,
    params: node.params.map(param => isIdentifier(param) ? param.name : 'unknown'),
    isAsync: node.async,
    isArrow: false,
    ...((filename || (!node.async && !node.generator)) && {
      body: filename ? printNativeFunction(node, filename) : generateCodeString(node, variables)
    })
  }
}

/** 根据 export declaration 构造 parser 的导出信息。 */
export function createExportInfo(
  node: ExportDefaultDeclaration | ExportNamedDeclaration,
  result: ScriptParserContext,
  type: 'default' | 'named'
): ExportInfo {
  const declaration = node.declaration
  const id = declaration && 'id' in declaration ? declaration.id : undefined
  return {
    type,
    name: type === 'named' && id?.type === 'Identifier' ? id.name : undefined,
    value: node.declaration ? extractArgumentValue(node.declaration, result.variables) : undefined
  }
}

function createMacroVariableInit(
  init: VariableDeclarator['init'],
  name: string,
  result: ScriptParserContext,
  calleeName: string | null
): { initValue: ScriptVariableInitializer | undefined, isReactive: boolean, macroType?: string } {
  if (!init) {
    return { initValue: undefined, isReactive: false }
  }

  if (!isCallExpression(init)) {
    return {
      initValue: result.filename && (isArrowFunctionExpression(init) || isFunctionExpression(init))
        ? printNativeFunction(init, result.filename, true)
        : extractArgumentValue(init, result.variables),
      isReactive: false
    }
  }

  if (calleeName === 'customRef') return { initValue: undefined, isReactive: true, macroType: 'ref' }
  if (calleeName === 'ref' || calleeName === 'reactive' || calleeName === 'computed') {
    const argument = init.arguments[0]
    return {
      initValue: result.filename && (isArrowFunctionExpression(argument) || isFunctionExpression(argument))
        ? printNativeFunction(argument, result.filename, true)
        : argument ? extractArgumentValue(argument, result.variables) : undefined,
      isReactive: true,
      macroType: calleeName
    }
  }

  if (calleeName === 'defineModel') {
    return {
      initValue: extractDefineModelInfo(init, name, result),
      isReactive: false,
      macroType: calleeName
    }
  }

  if (calleeName === 'defineProps' || calleeName === 'defineEmits' || calleeName === 'defineSlots' || calleeName === 'useId') {
    return {
      initValue: { variable: name },
      isReactive: false,
      macroType: calleeName
    }
  }

  if (calleeName === 'withDefaults') {
    return {
      initValue: undefined,
      isReactive: false,
      macroType: calleeName
    }
  }

  if (calleeName === 'useTemplateRef') {
    return {
      initValue: extractUseTemplateRefInfo(init, name),
      isReactive: false,
      macroType: calleeName
    }
  }

  if (calleeName === 'inject') {
    return {
      initValue: {
        variable: name,
        key: init.arguments[0] ? extractArgumentValue(init.arguments[0], result.variables) : ''
      },
      isReactive: false,
      macroType: calleeName
    }
  }

  if (calleeName && [
    'shallowReadonly',
    'getCurrentScope',
    'getCurrentInstance',
    'useSlots',
    'useAttrs',
    'toRefs',
    'toRef',
    'readonly'
  ].includes(calleeName)) {
    return {
      initValue: { api: calleeName, variable: name },
      isReactive: false,
      macroType: 'unsupportedCompositionApi'
    }
  }

  return {
    initValue: extractArgumentValue(init, result.variables),
    isReactive: false
  }
}
