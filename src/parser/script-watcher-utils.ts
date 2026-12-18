/**
 * Vue 3.5 watch / watchEffect / watchPostEffect / watchSyncEffect / onWatcherCleanup
 * 静态分析与原生映射提取工具（在 lowerMacroReferences 之后运行）。
 */

import type { Binding, NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { generateCode, traverseAST } from '@/utils/index.js'
import { getSetupFunctionPath, getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import { readStaticScriptValue, unwrapSetupLiteral } from './script-static-value.js'
import { directWatchProp, projectWatchProps, readWatchResultMode } from './script-watcher-result.js'
import { NativeFunctionCodegenError, printNativeFunction } from './native-function-codegen.js'
import { isNativeProps, isProjectedProps, isStaticPropsMemberObject } from './script-native-props.js'

export interface NativeWatcherSpec {
  kind: 'watch' | 'watchEffect'
  apiName: 'watch' | 'watchEffect' | 'watchPostEffect' | 'watchSyncEffect'
  sourceGetterCode: string
  callbackCode: string
  immediate: boolean
  deep: boolean | number
  sourceDepths?: Array<true | number>
  once: boolean
  isMultiSource: boolean
  shallowResult: boolean
  containerDepth?: number
  containerSources?: number[]
  flush: 'pre' | 'post' | 'sync'
  observedProps: string[]
  allProps?: boolean
  directProp?: string
  triggerRefs: string[]
  stopHandle?: string
}

const WATCH_APIS = new Set(['watch', 'watchEffect', 'watchPostEffect', 'watchSyncEffect'])

function unsupportedWatcher(path: NodePath<t.CallExpression>, api: string, filename: string, reason: string): never {
  throw new NativeFunctionCodegenError(path.node.loc?.start.line,
    `${api} 无法等价映射到原生微信小程序：${reason}`, filename)
}

export function validateWatcherCalls(ast: t.File, filename: string): void {
  traverseAST(ast, {
    CallExpression(path) {
      const api = getVueCallName(path.node, path.scope)
      if (!api || !WATCH_APIS.has(api)) return
      const fail = (message: string) => {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line, `${api} ${message}`, filename)
      }
      if (path.getFunctionParent()) fail('只支持在 setup 顶层注册，请将监听器移到 setup 顶层')
      if (api !== 'watch') return
      const source = unwrapSetupLiteral(path.node.arguments[0])
      const sources = t.isArrayExpression(source) ? source.elements : [source]
      const injected = sources.find(node => {
        node = unwrapSetupLiteral(node)
        if (!t.isIdentifier(node)) return false
        const declaration = path.scope.getBinding(node.name)?.path
        if (!declaration?.isVariableDeclarator() || !isSetupDeclaration(declaration.parentPath)) return false
        const init = declaration.node.init
        return t.isCallExpression(init) && getVueCallName(init, declaration.scope) === 'inject'
      })
      if (t.isIdentifier(injected)) fail(`无法映射直接注入监听源 "${injected.name}"；请改为通过组件属性传递要监听的值`)
    }
  })
}

export function extractNativeWatchers(ast: t.File, filename: string, setupModule?: string): NativeWatcherSpec[] {
  const refLikeNames = new Set<string>()
  const reactiveNames = new Set<string>()
  const modelProps = new Set<string>()
  const specs: NativeWatcherSpec[] = []
  const stopHandleBindings = new Map<Binding, string>()

  traverseAST(ast, {
    VariableDeclarator(path) {
      if (!isSetupDeclaration(path.parentPath)) return
      const { id, init } = path.node
      if (!t.isCallExpression(init)) return
      const api = getVueCallName(init, path.scope)
      if (api === 'defineModel') {
        const arg = init.arguments[0]
        modelProps.add(t.isStringLiteral(arg) ? arg.value : 'modelValue')
      }
      if (!t.isIdentifier(id)) return
      if (api === 'ref' || api === 'customRef' || api === 'computed' || api === 'useTemplateRef') {
        refLikeNames.add(id.name)
      } else if (api === 'reactive') {
        reactiveNames.add(id.name)
      }
    }
  })

  traverseAST(ast, {
    Program(program) {
      const toRemove: NodePath[] = []

      for (const stmt of program.get('body')) {
        let callPath: NodePath<t.CallExpression> | null = null
        let stopHandle: string | undefined
        let stopBinding: Binding | undefined

        if (stmt.isExpressionStatement() && stmt.get('expression').isCallExpression()) {
          callPath = stmt.get('expression') as NodePath<t.CallExpression>
        } else if (stmt.isVariableDeclaration() && stmt.node.declarations.length === 1) {
          const declPath = stmt.get('declarations')[0]
          if (declPath) {
            const id = declPath.node.id
            const initPath = declPath.get('init')
            if (t.isIdentifier(id) && initPath.isCallExpression()) {
              callPath = initPath
              stopHandle = id.name
              stopBinding = program.scope.getBinding(id.name)
            }
          }
        }

        if (!callPath) continue
        const apiName = getVueCallName(callPath.node, callPath.scope)
        if (!apiName || !WATCH_APIS.has(apiName)) continue

        const spec = apiName === 'watch'
          ? parseWatchCall(callPath, refLikeNames, reactiveNames, modelProps, filename, stopHandle, setupModule)
          : parseWatchEffectCall(callPath, apiName as 'watchEffect' | 'watchPostEffect' | 'watchSyncEffect', refLikeNames, reactiveNames, modelProps, filename, stopHandle)

        specs.push(spec)
        if (stopHandle && stopBinding) {
          stopHandleBindings.set(stopBinding, stopHandle)
        }
        toRemove.push(stmt)
      }

      for (const stmt of toRemove) {
        stmt.remove()
      }

      if (toRemove.length > 0) {
        program.scope.crawl()
      }
      program.skip()
    }
  })

  traverseAST(ast, {
    CallExpression(path) {
      const api = getVueCallName(path.node, path.scope)
      if (api === 'onWatcherCleanup') {
        unsupportedWatcher(path, api, filename, '清理回调须在可静态映射的 watcher 回调内注册')
      } else if (api && WATCH_APIS.has(api)) {
        unsupportedWatcher(path, api, filename, '不支持此注册位置；请在 setup 顶层单独调用，或将返回的停止句柄赋给单个变量')
      }
    }
  })

  // 将函数体内对 stop handle 的调用重写为 this.<stopHandle>
  if (stopHandleBindings.size > 0) {
    const stopNames = new Set(stopHandleBindings.values())
    traverseAST(ast, {
      ReferencedIdentifier(path) {
        if (!path.getFunctionParent()) return
        if (!stopNames.has(path.node.name)) return
        if (path.scope.getBinding(path.node.name)) return
        if (path.parentPath.isMemberExpression() && path.parentPath.node.property === path.node && !path.parentPath.node.computed) {
          return
        }
        path.replaceWith(t.memberExpression(t.thisExpression(), t.identifier(path.node.name)))
      }
    })
  }

  return specs
}

function parseWatchCall(
  callPath: NodePath<t.CallExpression>,
  refLikeNames: Set<string>,
  reactiveNames: Set<string>,
  modelProps: Set<string>,
  filename: string,
  stopHandle?: string,
  setupModule?: string
): NativeWatcherSpec {
  const args = callPath.node.arguments
  const sourceNode = unwrapSetupLiteral(args[0])
  const [, callbackNode, optionsNode] = args
  const fail = (reason: string): never => unsupportedWatcher(callPath, 'watch', filename, reason)
  if (args.length > 3) fail('参数过多；只接受监听源、回调和可选的选项')
  if (!sourceNode) return fail('缺少监听源；请传入可静态分析的 ref、reactive、getter 或多源数组')
  if (!callbackNode) return fail('缺少回调；请传入内联函数或具名 setup 函数')

  const opts = parseWatchOptions(optionsNode, callPath)
  if (!opts) return fail('不支持此选项；请使用可静态分析的选项对象，不含 onTrack/onTrigger，并使用有效的 flush 值')

  const observedProps = new Set<string>()
  const triggerRefs = new Set<string>()
  const mode = !opts.deep ? readWatchResultMode(callPath.get('arguments')[0]!) : 0
  const parsedSource = buildWatchSourceGetter(sourceNode, refLikeNames, reactiveNames, modelProps, observedProps, filename, triggerRefs)
  if (!parsedSource) return fail('不支持此监听源；请传入可静态分析的 ref、reactive、getter 或多源数组')

  const importedCallback = setupModule && t.isMemberExpression(callbackNode) &&
    t.isIdentifier(callbackNode.object, { name: setupModule }) && t.isStringLiteral(callbackNode.property)
  const printedCallback = t.isArrowFunctionExpression(callbackNode) || t.isFunctionExpression(callbackNode)
    ? printNativeFunction(cloneAndRewriteCleanup(callbackNode, callPath.scope, refLikeNames), filename)
    : t.isIdentifier(callbackNode) && getSetupFunctionPath(callbackNode.name, callPath.scope)
      ? `this.${callbackNode.name}`
      : importedCallback ? generateCode(callbackNode).code : undefined
  if (!printedCallback) return fail('不支持此回调；请传入内联函数或具名 setup 函数')
  const callbackCode = `function(__newVal, __oldVal, __onCleanup) { return (${printedCallback}).call(${importedCallback ? 'undefined' : 'this'}, __newVal, __oldVal, __onCleanup); }`
  const shallowReactiveSource = opts.deep === false || opts.deep === 0
  const sourceDepths = !opts.deep && parsedSource.reactiveSources?.map(isReactive =>
    isReactive ? (shallowReactiveSource ? 1 : true) : 0
  )

  return {
    kind: 'watch',
    apiName: 'watch',
    sourceGetterCode: parsedSource.getterCode,
    callbackCode,
    immediate: opts.immediate,
    deep: sourceDepths ? true : parsedSource.implicitDeep && shallowReactiveSource ? 1 :
      opts.deep ?? parsedSource.implicitDeep,
    ...(sourceDepths && { sourceDepths }),
    once: opts.once,
    isMultiSource: parsedSource.isMultiSource,
    shallowResult: typeof mode === 'number' && mode > 0,
    ...(typeof mode === 'number' && mode > 1 && { containerDepth: mode }),
    ...(Array.isArray(mode) && mode.some(Boolean) && { containerSources: mode }),
    ...(parsedSource.directProp !== undefined && { directProp: parsedSource.directProp }),
    flush: opts.flush,
    observedProps: Array.from(observedProps),
    ...(observedProps.has('*') && { allProps: true }),
    triggerRefs: [...triggerRefs],
    ...(stopHandle && { stopHandle })
  }
}

function parseWatchEffectCall(
  callPath: NodePath<t.CallExpression>,
  apiName: 'watchEffect' | 'watchPostEffect' | 'watchSyncEffect',
  refLikeNames: Set<string>,
  reactiveNames: Set<string>,
  modelProps: Set<string>,
  filename: string,
  stopHandle?: string
): NativeWatcherSpec {
  const args = callPath.node.arguments
  const fail = (reason: string): never => unsupportedWatcher(callPath, apiName, filename, reason)
  if (args.length > 2) fail('参数过多；只接受回调和可选的选项')

  const [effectNode, optionsNode] = args
  if (!t.isArrowFunctionExpression(effectNode) && !t.isFunctionExpression(effectNode)) {
    return fail('不支持此回调；请传入内联函数')
  }

  const opts = parseWatchOptions(optionsNode, callPath)
  if (!opts) return fail('不支持此选项；请使用可静态分析的选项对象，不含 onTrack/onTrigger，并使用有效的 flush 值')

  const deps: string[] = []
  const depSet = new Set<string>()
  const observedProps = new Set<string>()
  const triggerRefs = new Set<string>()
  let implicitDeep = false

  // 先将 effectNode 中裸 ref.value 规范为 this.<ref>.value 再扫描依赖
  const normalizedEffect = cloneAndRewriteCleanup(effectNode, callPath.scope, refLikeNames)
  const cleanupParamName = t.isIdentifier(normalizedEffect.params[0]) ? normalizedEffect.params[0].name : null
  const scanned = new Set<string>()
  function scan(fn: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression): void {
    const expression = t.isFunctionDeclaration(fn) ? t.toExpression(t.cloneNode(fn, true)) : t.cloneNode(fn, true)
    const isolated = t.file(t.program([t.expressionStatement(expression)]))
    traverseAST(isolated, {
    CallExpression(path) {
      // cleanup 回调内读取/写入的状态不属于 watchEffect 同步追踪依赖
      if (
        t.isIdentifier(path.node.callee) &&
        (path.node.callee.name === '__onCleanup' ||
          (cleanupParamName && path.node.callee.name === cleanupParamName))
      ) {
        path.skip()
        return
      }
      if (isProjectedProps(path.node)) observedProps.add('*')
      const callee = path.node.callee
      if (t.isMemberExpression(callee) && !callee.computed && t.isThisExpression(callee.object) &&
        t.isIdentifier(callee.property) && !scanned.has(callee.property.name)) {
        const name = callee.property.name
        const helper = getSetupFunctionPath(name, callPath.scope)?.node
        if (helper && !helper.async && !helper.generator) {
          scanned.add(name)
          const expression = t.isFunctionDeclaration(helper) ? t.toExpression(t.cloneNode(helper, true)) : t.cloneNode(helper, true)
          scan(rewriteRefValueAccesses(expression, refLikeNames))
        }
      }
    },
    MemberExpression(path) {
      const { object, property, computed } = path.node
      if (computed || !t.isIdentifier(property)) return
      // 写入目标（如 summary.value = ...）不作为读依赖追踪
      const parent = path.parentPath
      if (
        (parent.isAssignmentExpression() && parent.node.left === path.node) ||
        (parent.isUpdateExpression() && parent.node.argument === path.node)
      ) {
        return
      }

      if (isNativeProps(path.node) && !isStaticPropsMemberObject(path)) observedProps.add('*')

      // this.properties.<prop>
      if (
        t.isMemberExpression(object) &&
        !object.computed &&
        t.isThisExpression(object.object) &&
        t.isIdentifier(object.property, { name: 'properties' })
      ) {
        const expr = `this.properties.${property.name}`
        observedProps.add(property.name)
        if (!depSet.has(expr)) {
          depSet.add(expr)
          deps.push(expr)
        }
        return
      }

      // this.data.<key>
      if (
        t.isMemberExpression(object) &&
        !object.computed &&
        t.isThisExpression(object.object) &&
        t.isIdentifier(object.property, { name: 'data' })
      ) {
        const expr = `this.data.${property.name}`
        if (modelProps.has(property.name)) observedProps.add(property.name)
        if (!depSet.has(expr)) {
          depSet.add(expr)
          deps.push(expr)
        }
        return
      }

      // this.<ref>.value
      if (
        property.name === 'value' &&
        t.isMemberExpression(object) &&
        !object.computed &&
        t.isThisExpression(object.object) &&
        t.isIdentifier(object.property) &&
        refLikeNames.has(object.property.name)
      ) {
        triggerRefs.add(object.property.name)
        const expr = `this.${object.property.name}.value`
        if (!depSet.has(expr)) {
          depSet.add(expr)
          deps.push(expr)
        }
        return
      }

      // this.<reactive>
      if (t.isThisExpression(object) && reactiveNames.has(property.name)) {
        const expr = `this.${property.name}`
        implicitDeep = true
        if (!depSet.has(expr)) {
          depSet.add(expr)
          deps.push(expr)
        }
      }
    }
    })
  }
  scan(normalizedEffect)

  const allProps = observedProps.has('*')
  if (!allProps && deps.length === 0 && !(t.isBlockStatement(effectNode.body) && effectNode.body.body.length === 0)) {
    return fail('无法静态追踪回调的响应式依赖；请在内联回调中直接读取依赖')
  }

  const clonedEffect = cloneAndRewriteCleanup(effectNode, callPath.scope, refLikeNames)
  const printedEffect = printNativeFunction(clonedEffect, filename)
  const callbackCode = `function(__onCleanup) { return (${printedEffect}).call(this, __onCleanup); }`
  const sources = allProps ? ['...Object.values(props)', ...deps] : deps
  const sourceGetterCode = `function(${allProps ? 'props' : ''}) { return [${sources.join(', ')}]; }`

  return {
    kind: 'watchEffect',
    apiName,
    sourceGetterCode,
    callbackCode,
    immediate: true,
    deep: Boolean(opts.deep) || implicitDeep,
    once: opts.once,
    isMultiSource: true,
    shallowResult: false,
    flush: apiName === 'watchSyncEffect' ? 'sync' : apiName === 'watchPostEffect' ? 'post' : opts.flush,
    observedProps: Array.from(observedProps),
    ...(allProps && { allProps }),
    triggerRefs: [...triggerRefs],
    ...(stopHandle && { stopHandle })
  }
}

function buildWatchSourceGetter(
  sourceNode: t.Node,
  refLikeNames: Set<string>,
  reactiveNames: Set<string>,
  modelProps: Set<string>,
  observedProps: Set<string>,
  filename: string,
  triggerRefs: Set<string>
): { getterCode: string; implicitDeep: boolean; isMultiSource: boolean; reactiveSources?: boolean[]; directProp?: string } | null {
  sourceNode = unwrapSetupLiteral(sourceNode)!
  if (isNativeProps(sourceNode) || isProjectedProps(sourceNode)) {
    observedProps.add('*')
    return { getterCode: 'function(props) { return props; }', implicitDeep: true, isMultiSource: false }
  }
  if (t.isIdentifier(sourceNode)) {
    if (refLikeNames.has(sourceNode.name)) {
      triggerRefs.add(sourceNode.name)
      return {
        getterCode: `function() { return this.${sourceNode.name}.value; }`,
        implicitDeep: false,
        isMultiSource: false
      }
    }
    if (reactiveNames.has(sourceNode.name)) {
      return {
        getterCode: `function() { return this.${sourceNode.name}; }`,
        implicitDeep: true,
        isMultiSource: false
      }
    }
    return null
  }

  if (t.isArrowFunctionExpression(sourceNode) || t.isFunctionExpression(sourceNode)) {
    const normalized = rewriteRefValueAccesses(t.cloneNode(sourceNode, true), refLikeNames)
    const getterProps = new Set<string>()
    collectObservedPropsFromNode(normalized, getterProps, modelProps)
    getterProps.forEach(prop => observedProps.add(prop))
    const wholeProps = getterProps.has('*')
    const projected = wholeProps ? projectWatchProps(normalized) : undefined
    const printed = printNativeFunction(projected?.getter ?? normalized, filename)
    const directProp = directWatchProp(normalized)
    return {
      getterCode: `function(${projected?.parameter ?? ''}) { return (${printed}).call(this); }`,
      ...(directProp !== undefined && { directProp }),
      implicitDeep: false,
      isMultiSource: false
    }
  }

  if (t.isArrayExpression(sourceNode) && sourceNode.elements.length > 0) {
    const elementExprs: string[] = []
    const reactiveSources: boolean[] = []
    for (const el of sourceNode.elements) {
      if (!el || t.isSpreadElement(el)) return null
      const single = buildWatchSourceGetter(el, refLikeNames, reactiveNames, modelProps, observedProps, filename, triggerRefs)
      if (!single || single.isMultiSource) return null
      reactiveSources.push(single.implicitDeep)
      elementExprs.push(`(${single.getterCode}).call(this, props)`)
    }
    const implicitDeep = reactiveSources.includes(true)
    return {
      getterCode: `function(props) { return [${elementExprs.join(', ')}]; }`,
      implicitDeep,
      isMultiSource: true,
      ...(implicitDeep && { reactiveSources })
    }
  }

  return null
}

function collectObservedPropsFromNode(node: t.Node, observedProps: Set<string>, modelProps: Set<string>): void {
  const isolated = t.file(t.program([t.expressionStatement(t.cloneNode(node as t.Expression, true))]))
  traverseAST(isolated, {
    CallExpression(path) {
      if (isProjectedProps(path.node)) observedProps.add('*')
    },
    MemberExpression(path) {
      const { object, property, computed } = path.node
      if (!computed && t.isThisExpression(object) && t.isIdentifier(property, { name: 'properties' })) {
        const parent = path.parent
        if (!(t.isMemberExpression(parent) || t.isOptionalMemberExpression(parent)) ||
          parent.object !== path.node || (parent.computed && !t.isStringLiteral(parent.property))) {
          observedProps.add('*')
        } else {
          const name = t.isStringLiteral(parent.property) ? parent.property.value :
            t.isIdentifier(parent.property) ? parent.property.name : undefined
          if (name) observedProps.add(name)
        }
      }
      if (
        t.isMemberExpression(object) &&
        !object.computed &&
        t.isThisExpression(object.object) &&
        t.isIdentifier(object.property)
      ) {
        const name = computed ? t.isStringLiteral(property) && property.value : t.isIdentifier(property) && property.name
        if (name && object.property.name === 'data' && modelProps.has(name)) {
          observedProps.add(name)
        }
      }
    }
  })
}

function parseWatchOptions(
  optionsNode: t.Node | undefined,
  callPath: NodePath<t.CallExpression>
): { immediate: boolean; deep?: NativeWatcherSpec['deep']; once: boolean; flush: NativeWatcherSpec['flush'] } | null {
  if (!optionsNode) {
    return { immediate: false, once: false, flush: 'pre' }
  }
  optionsNode = unwrapSetupLiteral(optionsNode) ?? undefined
  if (t.isIdentifier(optionsNode)) {
    const binding = callPath.scope.getBinding(optionsNode.name)
    if (!binding?.constant || binding.kind !== 'const' || !binding.path.isVariableDeclarator() ||
      !isSetupDeclaration(binding.path.parentPath) || binding.referencePaths.length !== 1 ||
      (binding.path.node.end ?? Infinity) > (callPath.node.start ?? -1)) return null
    optionsNode = unwrapSetupLiteral(binding.path.node.init) ?? undefined
  }
  const value = readStaticScriptValue(optionsNode)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if ('onTrack' in record || 'onTrigger' in record) {
    return null
  }
  const flush = record.flush ?? 'pre'
  if (flush !== 'pre' && flush !== 'post' && flush !== 'sync') return null
  return {
    immediate: Boolean(record.immediate),
    ...(record.deep !== undefined && { deep: typeof record.deep === 'number' ? record.deep : Boolean(record.deep) }),
    once: Boolean(record.once),
    flush
  }
}

function cloneAndRewriteCleanup(
  fnNode: t.ArrowFunctionExpression | t.FunctionExpression,
  outerScope: NodePath['scope'],
  refLikeNames: Set<string>
): t.ArrowFunctionExpression | t.FunctionExpression {
  const cloned = t.cloneNode(fnNode, true)
  const isolated = t.file(t.program([t.expressionStatement(cloned)]))
  traverseAST(isolated, {
    CallExpression(path) {
      const callee = path.node.callee
      if (!t.isIdentifier(callee)) return
      const localName = callee.name
      const isCleanup = localName === 'onWatcherCleanup' ||
        getVueCallName(t.callExpression(t.identifier(localName), []), outerScope) === 'onWatcherCleanup'
      if (isCleanup) {
        path.node.callee = t.identifier('__onCleanup')
      }
    },
    MemberExpression(path) {
      const { object, property, computed } = path.node
      if (
        !computed &&
        t.isIdentifier(object) &&
        refLikeNames.has(object.name) &&
        t.isIdentifier(property, { name: 'value' }) &&
        !path.scope.getBinding(object.name)
      ) {
        path.node.object = t.memberExpression(t.thisExpression(), t.identifier(object.name))
      }
    }
  })
  return (isolated.program.body[0] as t.ExpressionStatement).expression as t.ArrowFunctionExpression | t.FunctionExpression
}

function rewriteRefValueAccesses(
  fnNode: t.ArrowFunctionExpression | t.FunctionExpression,
  refLikeNames: Set<string>
): t.ArrowFunctionExpression | t.FunctionExpression {
  const isolated = t.file(t.program([t.expressionStatement(fnNode)]))
  traverseAST(isolated, {
    MemberExpression(path) {
      const { object, property, computed } = path.node
      if (
        !computed &&
        t.isIdentifier(object) &&
        refLikeNames.has(object.name) &&
        t.isIdentifier(property, { name: 'value' }) &&
        !path.scope.getBinding(object.name)
      ) {
        path.node.object = t.memberExpression(t.thisExpression(), t.identifier(object.name))
      }
    }
  })
  return (isolated.program.body[0] as t.ExpressionStatement).expression as t.ArrowFunctionExpression | t.FunctionExpression
}
