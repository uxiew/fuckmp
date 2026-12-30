/**
 * Script 解析器
 */

import { isPageComponent, parseScript, traverseAST } from '@/utils/index.js'
import { VUE3_MACROS } from '@/types/index.js'
import type { File, FunctionDeclaration, ImportDeclaration, CallExpression, ExportDefaultDeclaration, ExportNamedDeclaration, VariableDeclaration } from '@babel/types'
import { logger } from '@/utils/index.js'
import type { NodePath } from '@babel/traverse'
import { isCallExpression } from '@babel/types'
import type { ScriptArgumentValue } from './script-codegen-node-utils.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
import { lowerNativeCompositionBoundaries } from './script-native-composition-boundaries.js'
import { lowerNativeAsyncComponents } from './script-native-async-component.js'
import { validateNativeExpose } from './script-native-expose.js'
import { validateReservedScriptFields } from './script-reserved-fields.js'
import { getVueCallName, isSetupCall, isSetupDeclaration } from './script-binding-utils.js'
import { lowerLocalComposables } from './script-composable-utils.js'
import { lowerPlatformBoundaries } from './script-platform-boundaries.js'
import { extractWxsImports, type WxsDeclaration } from './wxs-declarations.js'
import { lowerCompositionApiHelpers, type CompositionApiWarning } from './script-composition-api-utils.js'
import { lowerMacroReferences, validateNativeToRefsSpread } from './script-native-macro-utils.js'
import { lowerStaticUseAttrs, lowerStaticUseSlots, type NativeAttrsReads, type NativeSlotsReads } from './script-native-attrs.js'
import { collectSetupInitializers } from './script-setup-initializers.js'
import { lowerSetupModuleImports, type SetupModuleImports, type SkipSetupModuleImport } from './script-setup-modules.js'
import type { SetupInitializer, SetupStaticValue } from '@/types/compiler.js'
import { extractNativeProvideInject, hoistInlineProvides, unsupportedInlineProvide, type NativeInjectSpec, type NativeProvideSpec } from './script-provide-inject-utils.js'
import { extractNativeWatchers, type NativeWatcherSpec } from './script-watcher-utils.js'
import { validateWatcherCalls } from './script-watcher-utils.js'
import {
  createExportInfo,
  createFunctionInfo,
  createImportInfo,
  createVariableInfoFromDeclarator,
  createVueMacroCall
} from './script-parser-utils.js'

/**
 * Script 解析结果
 */
export interface ScriptParseResult {
  filename?: string
  wxsDeclarations?: WxsDeclaration[]
  /** AST */
  ast: File
  /** 导入的模块 */
  imports: Map<string, ImportInfo>
  /** Vue3 宏调用 */
  macros: Map<string, MacroCall[]>
  /** 变量声明 */
  variables: Map<string, VariableInfo>
  /** 函数声明 */
  functions: Map<string, FunctionInfo>
  /** 导出信息 */
  exports: ExportInfo[]
  nativeMacroReferencesLowered?: true
  setupInitializers?: Map<string, SetupInitializer>
  setupModuleImports?: SetupModuleImports
  composableSources?: string[]
  setupStatements?: Array<{ description: string; macroName?: string; line?: number }>
  compositionWarnings?: CompositionApiWarning[]
  nativeAttrs?: NativeAttrsReads
  nativeSlots?: NativeSlotsReads
  nativeWatchers?: NativeWatcherSpec[]
  nativeProvides?: NativeProvideSpec[]
  nativeInjects?: NativeInjectSpec[]
}

/**
 * 导入信息
 */
export interface ImportInfo {
  source: string
  specifiers: Array<{
    type: 'default' | 'named' | 'namespace'
    imported?: string
    local: string
    typeOnly?: true
  }>
  isVue: boolean
  isComponent: boolean
  isStyle: boolean
}

/**
 * 宏调用信息
 */
export interface MacroCall {
  name: string
  arguments: ScriptArgumentValue[]
  location: string
  typeParameters?: CallExpression['typeParameters']
  runtimeArgument?: CallExpression['arguments'][number]
  propDefaults?: Record<string, SetupStaticValue>
}

/**
 * 变量信息
 */
export type ScriptVariableInitializer = ScriptArgumentValue | Record<string, ScriptArgumentValue | undefined>

export interface VariableInfo {
  name: string
  line?: number
  computedSetter?: string
  computedWarning?: string
  shallowRef?: true
  customRef?: true
  shallowReactive?: true
  sharedKey?: string
  type: 'const' | 'let' | 'var'
  init?: ScriptVariableInitializer | undefined
  literalStringInitializer?: string
  isReactive: boolean
  macroType?: string
}

/**
 * 函数信息
 */
export interface FunctionInfo {
  name: string
  params: string[]
  isAsync: boolean
  isArrow: boolean
  body?: string
}

/**
 * 导出信息
 */
export interface ExportInfo {
  type: 'default' | 'named'
  name?: string | undefined
  value?: ScriptArgumentValue | undefined
}

/**
 * Script 解析器类
 */
export class ScriptParser {
  constructor(private readonly validateEmitPayloads = false) {}
  /**
   * 解析脚本内容
   */
  async parseScript(content: string, filename: string, inputRoot = process.cwd(), isPage = isPageComponent(filename),
    skipSetupModuleImport: SkipSetupModuleImport = () => false,
    templateImports?: ReadonlyMap<string, number>, trackSetupDependency?: (file: string, missing?: boolean) => void): Promise<ScriptParseResult> {
    try {
      logger.debug(`解析脚本: ${filename}`)

      // 解析为 AST
      const ast = parseScript(content)
      validateReservedScriptFields(ast, filename)
      lowerNativeAsyncComponents(ast, filename)
      validateNativeExpose(ast, filename, isPage)
      const rejectTopLevelAwait = (path: NodePath) => {
        if (!path.getFunctionParent()) {
          throw new NativeFunctionCodegenError(path.node.loc?.start.line,
            '原生初始化不支持顶层 await；请先声明 ref，再在异步 onLoad（页面）或 onMounted（组件）中更新', filename)
        }
      }
      traverseAST(ast, {
        AwaitExpression: rejectTopLevelAwait,
        ForOfStatement(path) { if (path.node.await) rejectTopLevelAwait(path) }
      })
      const wxsDeclarations = extractWxsImports(ast, filename)
      const composableSources = lowerLocalComposables(ast, filename, isPage, inputRoot, trackSetupDependency)
      const propInputs = new Map<string, 'value' | 'ref'>()
      const inlineProvides = hoistInlineProvides(ast, filename, isPage, propInputs)
      const shallowReactive = lowerNativeCompositionBoundaries(ast, filename)
      const shallowRefs = new WeakSet<CallExpression>()
      const attrs = lowerStaticUseAttrs(ast, filename, isPage)
      const slots = lowerStaticUseSlots(ast, filename, isPage, attrs.supported)
      validateNativeToRefsSpread(ast, filename)
      const compositionWarnings = [...lowerPlatformBoundaries(ast, filename), ...attrs.warnings, ...slots.warnings,
        ...lowerCompositionApiHelpers(ast, shallowRefs, filename, attrs.supported)]
      validateWatcherCalls(ast, filename)
      const writableSetup = new Set<string>()
      compositionWarnings.push(...lowerMacroReferences(ast, filename, writableSetup, this.validateEmitPayloads))
      const setupModuleImports = lowerSetupModuleImports(ast, skipSetupModuleImport, templateImports)
      const { nativeProvides, nativeInjects } = extractNativeProvideInject(ast, filename, inputRoot, compositionWarnings, isPage, inlineProvides, propInputs)
      const setupInitializers = collectSetupInitializers(ast, filename, writableSetup, setupModuleImports?.identifier)
      const nativeWatchers = extractNativeWatchers(ast, filename, setupModuleImports?.identifier)

      // 初始化结果
      const result: ScriptParseResult = {
        filename,
        ...(wxsDeclarations.length && { wxsDeclarations }),
        ast,
        imports: new Map(),
        macros: new Map(),
        variables: new Map(),
        functions: new Map(),
        exports: [],
        nativeMacroReferencesLowered: true,
        setupInitializers,
        ...(setupModuleImports && { setupModuleImports }),
        ...(composableSources.length > 0 && { composableSources }),
        ...(compositionWarnings.length > 0 && { compositionWarnings }),
        ...(attrs.nativeAttrs.bindings.size > 0 && { nativeAttrs: attrs.nativeAttrs }),
        ...(slots.nativeSlots.bindings.size > 0 && { nativeSlots: slots.nativeSlots }),
        ...(nativeWatchers.length > 0 && { nativeWatchers }),
        ...(nativeProvides.length > 0 && { nativeProvides }),
        ...(nativeInjects.length > 0 && { nativeInjects })
      }
      const setupStatements: NonNullable<ScriptParseResult['setupStatements']> = []

      // 遍历 AST 收集信息
      traverseAST(ast, {
        ImportDeclaration: (path) => {
          this.handleImportDeclaration(path.node, result)
        },
        CallExpression: (path) => {
          if (isSetupCall(path)) this.handleCallExpression(path, result)
        },
        Statement(path) {
          if (!path.parentPath?.isProgram() || path.isDeclaration() || path.isEmptyStatement()) return
          const expression = path.isExpressionStatement() ? path.node.expression : undefined
          const call = isCallExpression(expression) ? expression : undefined
          const macroName = call ? getVueCallName(call, path.scope) : null
          const description = call?.callee.type === 'Identifier' ? `${call.callee.name}()` : path.node.type
          const line = path.node.loc?.start.line
          setupStatements.push({
            description,
            ...(macroName && { macroName }),
            ...(line !== undefined && { line })
          })
        },
        VariableDeclaration: (path) => {
          if (isSetupDeclaration(path)) this.handleVariableDeclaration(path, result, shallowRefs, shallowReactive)
        },
        FunctionDeclaration: (path) => {
          if (isSetupDeclaration(path)) this.handleFunctionDeclaration(path.node, result)
        },
        ClassDeclaration(path) {
          if (!isSetupDeclaration(path)) return
          const name = path.node.id?.name
          throw new NativeFunctionCodegenError(path.node.loc?.start.line,
            `原生实例不支持顶层类声明${name ? ` ${name}` : ''}；请改用工厂函数`, filename)
        },
        ExportDefaultDeclaration: (path) => {
          this.handleExportDeclaration(path.node, result, 'default')
        },
        ExportNamedDeclaration: (path) => {
          this.handleExportDeclaration(path.node, result, 'named')
        }
      })
      if (setupStatements.length) result.setupStatements = setupStatements
      for (const [name, line] of inlineProvides) {
        const variable = result.variables.get(name)
        const initializer = setupInitializers.get(name)
        if (!variable?.isReactive || variable.computedWarning || initializer?.kind === 'unsupported') {
          throw unsupportedInlineProvide(filename, line,
            variable?.computedWarning ?? (initializer?.kind === 'unsupported' ? initializer.reason : undefined))
        }
      }

      logger.debug(`脚本解析完成: ${filename}`)

      return result

    } catch (error) {
      if (!(error instanceof NativeFunctionCodegenError)) logger.error(`脚本解析失败: ${filename}`, error as Error)
      throw error
    }
  }

  /**
   * 处理导入声明
   */
  private handleImportDeclaration(node: ImportDeclaration, result: ScriptParseResult): void {
    const importInfo = createImportInfo(node)
    const previous = result.imports.get(importInfo.source)
    if (importInfo.isComponent && previous) importInfo.specifiers.unshift(...previous.specifiers)
    result.imports.set(importInfo.source, importInfo)
  }

  /**
   * 处理调用表达式
   */
  private handleCallExpression(path: NodePath<CallExpression>, result: ScriptParseResult): void {
    const name = getVueCallName(path.node, path.scope)
    const macroCall = createVueMacroCall(path.node, result.variables, name, result.filename)
    if (!macroCall) return

    if (!result.macros.has(macroCall.name)) {
      result.macros.set(macroCall.name, [])
    }
    result.macros.get(macroCall.name)!.push(macroCall)
  }

  /**
   * 处理变量声明
   */
  private handleVariableDeclaration(
    path: NodePath<VariableDeclaration>, result: ScriptParseResult,
    shallowRefs: WeakSet<CallExpression>, shallowReactive: WeakSet<CallExpression>
  ): void {
    const { node, scope } = path
    node.declarations.forEach(declarator => {
      const name = isCallExpression(declarator.init) ? getVueCallName(declarator.init, scope) : null
      const variableInfo = createVariableInfoFromDeclarator(declarator, node.kind as 'const' | 'let' | 'var', result, name)
      if (variableInfo) {
        if (isCallExpression(declarator.init)) {
          if (shallowRefs.has(declarator.init)) variableInfo.shallowRef = true
          if (shallowReactive.has(declarator.init)) variableInfo.shallowReactive = true
        }
        result.variables.set(variableInfo.name, variableInfo)
      }
    })
  }

  /**
   * 处理函数声明
   */
  private handleFunctionDeclaration(node: FunctionDeclaration, result: ScriptParseResult): void {
    const functionInfo = createFunctionInfo(node, result.variables, result.filename)
    if (functionInfo) {
      result.functions.set(functionInfo.name, functionInfo)
    }
  }

  /**
   * 处理导出声明
   */
  private handleExportDeclaration(node: ExportDefaultDeclaration | ExportNamedDeclaration, result: ScriptParseResult, type: 'default' | 'named'): void {
    result.exports.push(createExportInfo(node, result, type))
  }

  /**
   * 检查是否使用了特定的 Vue3 特性
   */
  isUsingFeature(result: ScriptParseResult, feature: keyof typeof VUE3_MACROS): boolean {
    const macroName = VUE3_MACROS[feature]
    return result.macros.has(macroName) ||
      Array.from(result.imports.values()).some(imp =>
        imp.isVue && imp.specifiers.some(spec => spec.imported === macroName)
      )
  }

  /**
   * 获取组件的 props 定义
   */
  getPropsDefinition(result: ScriptParseResult): ScriptArgumentValue {
    const definePropsCall = result.macros.get('defineProps')?.[0]
    return definePropsCall?.arguments[0] || {}
  }

  /**
   * 获取组件的 emits 定义
   */
  getEmitsDefinition(result: ScriptParseResult): ScriptArgumentValue[] {
    const defineEmitsCall = result.macros.get('defineEmits')?.[0]
    const emitsArg = defineEmitsCall?.arguments[0]

    if (Array.isArray(emitsArg)) {
      return emitsArg
    } else if (typeof emitsArg === 'object' && emitsArg !== null) {
      return Object.keys(emitsArg)
    }

    return []
  }

  /**
   * 获取响应式变量
   */
  getReactiveVariables(result: ScriptParseResult): Map<string, VariableInfo> {
    const reactiveVars = new Map<string, VariableInfo>()

    result.variables.forEach((variable, name) => {
      if (variable.isReactive) {
        reactiveVars.set(name, variable)
      }
    })

    return reactiveVars
  }
}
