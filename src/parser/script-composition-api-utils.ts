/**
 * Vue 3.5 Composition API 辅助函数 AST 原生降级与映射工具。
 *
 * 在 lowerMacroReferences 之前执行：
 * - 支持静态等价/原生近似的 API 直接降级为原生 ref/computed/表达式及原生调度
 * - 不支持的 Composition API 收集显式 warning，避免静默失效
 */

import type { Binding, NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getSetupFunctionPath, getVueCallName, getVueImportName, isInjectRefDefault, isSetupCall, isSetupDeclaration, loweredComposableApis } from './script-binding-utils.js'
import { getStaticPropertyKey, readStaticScriptValue } from './script-static-value.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'

export interface CompositionApiWarning {
  api: string
  message: string
  line?: number | undefined
}

export const loweredReadonlySources = new WeakMap<t.VariableDeclarator, { value: t.Node; mark: 'r' | 's' }>()

const UNSUPPORTED_COMPOSITION_APIS: Record<string, string> = {
  getCurrentScope: 'getCurrentScope 依赖 Vue effect 作用域运行时，原生目标不支持，已降级忽略',
  onScopeDispose: 'onScopeDispose 依赖 Vue effect 作用域运行时，原生目标不支持，已降级忽略',
  getCurrentInstance: 'getCurrentInstance 依赖 Vue 运行时组件实例，原生小程序无等价实例对象，已降级忽略',
  useSlots: '仅支持组件中 const slots = useSlots() 后静态插槽存在性判断（如 slots.footer），不支持调用插槽函数、动态键或读取 slots 对象',
  useAttrs: '仅支持组件中 const attrs = useAttrs() 后静态读取 class/style/id/title/role/aria-*/data-*；不提供运行时 attrs 对象',
  isReactive: 'isReactive 依赖 Vue 响应式代理标记，原生薄桥未提供完整标记，已降级忽略',
  isReadonly: 'isReadonly 依赖 Vue 只读代理标记，原生薄桥未提供完整标记，已降级忽略',
  onErrorCaptured: 'onErrorCaptured 无对应微信小程序单组件错误捕获生命周期，已降级忽略',
  onRenderTracked: 'onRenderTracked 依赖 Vue 渲染追踪调试钩子，原生目标不支持，已降级忽略',
  onRenderTriggered: 'onRenderTriggered 依赖 Vue 渲染触发调试钩子，原生目标不支持，已降级忽略',
  onServerPrefetch: 'onServerPrefetch 仅适用于 SSR 环境，原生小程序目标不支持，已降级忽略'
}

export function lowerCompositionApiHelpers(ast: t.File, shallowRefs: WeakSet<t.CallExpression>, filename: string,
  staticAttrs?: WeakSet<t.CallExpression>): CompositionApiWarning[] {
  const warnings = lowerInjectFactoryApis(ast)

  // 第一步：展开 const { a, b } = toRefs(source) 为独立的 toRef 声明
  expandToRefsDeclarations(ast, warnings)

  // 第二步：收集顶层绑定种类（ref/computed/reactive/props）
  const refBindings = new Set<Binding>()
  const reactiveBindings = new Set<Binding>()
  const propBindings = new Set<Binding>()
  const readonlyBindings = new Map<Binding, { shallow: boolean; unwrap: boolean }>()
  const nextTickBindings = new WeakMap<t.Function, t.Identifier>()

  collectBindingKinds(ast, refBindings, reactiveBindings, propBindings)

  // 第三步：处理声明级 API（shallowRef / toRef / readonly）
  traverseAST(ast, {
    VariableDeclarator(path) {
      if (!isSetupDeclaration(path.parentPath)) return
      const { id, init } = path.node
      if (!t.isIdentifier(id) || !t.isCallExpression(init)) return

      const apiName = getVueCallName(init, path.scope)
      if (!apiName) return

      if (apiName === 'shallowRef') {
        shallowRefs.add(init)
        init.callee = t.identifier('ref')
        if (loweredComposableApis.has(init)) loweredComposableApis.set(init, 'ref')
        const binding = path.scope.getBinding(id.name)
        if (binding) refBindings.add(binding)
        return
      }

      if (apiName === 'toRef') {
        lowerToRefDeclarator(path, id, init, refBindings, reactiveBindings, propBindings, warnings)
        return
      }

      if (apiName === 'readonly' || apiName === 'shallowReadonly') {
        let arg = init.arguments[0]
        if (init.arguments.length !== 1 || !t.isExpression(arg)) return
        const binding = path.scope.getBinding(id.name)
        const inlineReactive = t.isCallExpression(arg) && getVueCallName(arg, path.scope) === 'reactive'
        if (inlineReactive) {
          const source = path.scope.generateUidIdentifier('fmpReadonlyReactive')
          for (const declaration of path.insertBefore(t.variableDeclarator(source, arg))) {
            path.scope.registerBinding('const', declaration)
          }
          arg = source
        }
        const source = t.isIdentifier(arg) ? path.scope.getBinding(arg.name) : undefined
        const isRef = Boolean(source && refBindings.has(source))
        const unwrap = inlineReactive || Boolean(source && reactiveBindings.has(source))
        const shallow = apiName === 'shallowReadonly'
        loweredReadonlySources.set(path.node, { value: arg, mark: shallow ? 's' : 'r' })
        if (binding) readonlyBindings.set(binding, { shallow, unwrap })
        if (!isRef && !unwrap) {
          if (readStaticScriptValue(arg) !== undefined) path.node.init = compositionCall('readonly', [arg, t.booleanLiteral(shallow)])
          return
        }
        if (binding && isRef) refBindings.add(binding)
        const value = isRef ? t.memberExpression(arg, t.identifier('value')) : arg
        const getter = t.arrowFunctionExpression([], shallow && isRef ? value : compositionCall('readonly', [value, t.booleanLiteral(shallow)]))
        const setter = t.arrowFunctionExpression([], compositionCall('warnReadonly', [t.stringLiteral(id.name)]))
        path.node.init = t.callExpression(t.identifier('computed'), [
          t.objectExpression([t.objectProperty(t.identifier('get'), getter), t.objectProperty(t.identifier('set'), setter)])
        ])
      }
    }
  })

  // 第四步：处理表达式级辅助函数（unref / toValue / isRef / toRaw / markRaw / nextTick）与不支持 API warning
  traverseAST(ast, {
    CallExpression(path) {
      const apiName = getVueCallName(path.node, path.scope)
      if (!apiName) return
      const [arg] = path.node.arguments
      if (apiName === 'customRef' && (!isSetupCall(path) || !path.parentPath.isVariableDeclarator() ||
        !t.isIdentifier(path.parentPath.node.id) || path.node.arguments.length !== 1 || !t.isExpression(arg))) {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line,
          '原生 customRef 需要在 setup 顶层声明：const name = customRef(factory)', filename)
      }
      if (apiName === 'isReadonly' && path.node.arguments.length === 1 && t.isIdentifier(arg)) {
        const injected = path.scope.getBinding(arg.name)?.path
        if (injected?.isVariableDeclarator() && isSetupDeclaration(injected.parentPath) &&
          t.isCallExpression(injected.node.init) && getVueCallName(injected.node.init, injected.scope) === 'inject') {
          const read = compositionCall('isReadonly', [arg])
          const declaration = path.parentPath
          if (isSetupCall(path) && declaration.isVariableDeclarator() && t.isIdentifier(declaration.node.id)) {
            const binding = declaration.scope.getBinding(declaration.node.id.name)
            if (binding) readonlyBindings.set(binding, { shallow: false, unwrap: true })
            path.replaceWith(t.callExpression(t.identifier('computed'), [t.arrowFunctionExpression([], read)]))
          } else {
            path.replaceWith(read)
          }
          return
        }
      }
      if (apiName in UNSUPPORTED_COMPOSITION_APIS) {
        if ((apiName === 'useAttrs' || apiName === 'useSlots') && staticAttrs?.has(path.node)) return
        const msg = UNSUPPORTED_COMPOSITION_APIS[apiName]
        if (msg) {
          warnings.push({
            api: apiName,
            message: msg,
            line: path.node.loc?.start.line
          })
        }
        if (path.getFunctionParent()) path.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
        return
      }

      if (apiName === 'shallowRef' || apiName === 'triggerRef' || apiName === 'readonly' ||
        apiName === 'shallowReadonly' || apiName === 'unref' || apiName === 'toValue' ||
        apiName === 'isRef' || apiName === 'markRaw' || apiName === 'toRaw') {
        const arg = path.node.arguments[0]
        if (apiName === 'shallowRef' && isInjectRefDefault(path)) return
        const topLevelStatement = path.parentPath.isExpressionStatement() && path.parentPath.parentPath?.isProgram()
        if (apiName === 'shallowRef' || !t.isExpression(arg) || path.node.arguments.length !== 1 ||
          (apiName === 'triggerRef' && topLevelStatement)) {
          warnings.push({ api: apiName, message: '该调用形式无法映射到原生实例，已省略', line: path.node.loc?.start.line })
          path.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
          return
        }
        if (apiName === 'triggerRef' || apiName === 'markRaw' || apiName === 'toRaw') {
          path.replaceWith(compositionCall(apiName, [arg]))
          return
        }
        if (apiName === 'readonly' || apiName === 'shallowReadonly') {
          path.replaceWith(compositionCall('readonly', [arg, t.booleanLiteral(apiName === 'shallowReadonly')]))
          return
        }
      }

      if (apiName === 'unref') {
        const arg = path.node.arguments[0]
        if (!arg || !t.isExpression(arg)) return
        if (t.isIdentifier(arg)) {
          const binding = path.scope.getBinding(arg.name)
          if (binding && refBindings.has(binding)) {
            path.replaceWith(t.memberExpression(t.cloneNode(arg), t.identifier('value')))
            return
          }
          if (binding && (reactiveBindings.has(binding) || propBindings.has(binding))) {
            path.replaceWith(t.cloneNode(arg))
            return
          }
        }
        path.replaceWith(compositionCall('unref', [arg]))
        return
      }

      if (apiName === 'toValue') {
        const arg = path.node.arguments[0]
        if (!arg || !t.isExpression(arg)) return
        if (t.isArrowFunctionExpression(arg) && !arg.async && arg.params.length === 0 && t.isExpression(arg.body)) {
          path.replaceWith(t.cloneNode(arg.body, true))
          return
        }
        if (t.isIdentifier(arg)) {
          const binding = path.scope.getBinding(arg.name)
          if (binding && refBindings.has(binding)) {
            path.replaceWith(t.memberExpression(t.cloneNode(arg), t.identifier('value')))
            return
          }
          const fn = binding?.path.isVariableDeclarator() ? binding.path.node.init : binding?.path.node
          if (binding?.constant && (t.isFunctionDeclaration(fn) || t.isArrowFunctionExpression(fn) || t.isFunctionExpression(fn))) {
            path.replaceWith(t.callExpression(arg, []))
            return
          }
        }
        path.replaceWith(compositionCall('toValue', [arg]))
        return
      }

      if (apiName === 'isRef') {
        const arg = path.node.arguments[0]
        if (!arg || !t.isExpression(arg)) return
        if (t.isIdentifier(arg)) {
          const binding = path.scope.getBinding(arg.name)
          if (binding && refBindings.has(binding)) {
            path.replaceWith(t.booleanLiteral(true))
            return
          }
          if (binding && (reactiveBindings.has(binding) || propBindings.has(binding))) {
            path.replaceWith(t.booleanLiteral(false))
            return
          }
        }
        path.replaceWith(compositionCall('isRef', [arg]))
        return
      }

      if (apiName === 'nextTick') {
        const arg = path.node.arguments[0]
        path.replaceWith(buildNextTickExpression(path, nextTickBindings, arg && t.isExpression(arg) ? arg : undefined))
      }
    }
  })

  // 检查对 readonly 绑定的写入操作并给出 warning
  if (readonlyBindings.size > 0) {
    traverseAST(ast, {
      'AssignmentExpression|UpdateExpression|UnaryExpression'(path) {
        const target = path.isAssignmentExpression() ? path.node.left :
          path.isUpdateExpression() || path.isUnaryExpression({ operator: 'delete' }) ? path.node.argument : undefined
        let root = target
        let depth = 0
        while (t.isMemberExpression(root)) { root = root.object; depth++ }
        if (!depth || !t.isIdentifier(root)) return
        const binding = path.scope.getBinding(root.name)
        const info = binding && readonlyBindings.get(binding)
        if (!info || (info.shallow && depth > 1)) return
        const api = info.shallow ? 'shallowReadonly' : 'readonly'
        warnings.push({ api, message: `检测到对只读绑定 "${root.name}" 的写入操作`, line: path.node.loc?.start.line })
      },
      ReferencedIdentifier(path) {
        if (!path.isIdentifier()) return
        const binding = path.scope.getBinding(path.node.name)
        if (binding && readonlyBindings.get(binding)?.unwrap && path.getFunctionParent() &&
          !path.findParent(parent => parent.isTSType())) {
          path.replaceWith(t.memberExpression(t.cloneNode(path.node), t.identifier('value')))
          path.skip()
        }
      }
    })
  }

  return warnings
}

function compositionCall(name: string, args: t.Expression[]): t.CallExpression {
  return t.callExpression(t.memberExpression(t.identifier('__fmpComposition'), t.identifier(name)), args)
}

const factoryApis = new Set([
  'ref', 'shallowRef', 'reactive', 'computed', 'toRef', 'toRefs', 'readonly', 'shallowReadonly',
  'isRef', 'isReadonly', 'unref', 'toValue', 'markRaw', 'toRaw', 'triggerRef'
])

function lowerInjectFactoryApis(ast: t.File): CompositionApiWarning[] {
  const warnings = new Map<t.Node, CompositionApiWarning>()
  const replacements = new Map<NodePath, string>()
  const unsupportedDefaults: NodePath[] = []

  traverseAST(ast, {
    VariableDeclarator(path) {
      if (!t.isIdentifier(path.node.id) || !isSetupDeclaration(path.parentPath)) return
      const call = path.get('init')
      if (!call.isCallExpression() || getVueCallName(call.node, call.scope) !== 'inject' ||
        !t.isBooleanLiteral(call.node.arguments[2], { value: true })) return
      const fallback = call.get('arguments')[1]
      if (!fallback) return
      const factory = fallback.isIdentifier()
        ? getSetupFunctionPath(fallback.node.name, fallback.scope)
        : fallback.isArrowFunctionExpression() || fallback.isFunctionExpression() ? fallback : undefined
      if (!factory) return

      let unsupported = false
      const visited = new Set<t.Node>()
      function reject(path: NodePath, api: string): void {
        unsupported = true
        warnings.set(path.node, {
          api,
          message: '注入默认值工厂无法在原生实例中映射此用法，使用 undefined；请返回原生数据或使用受支持的响应式 API',
          line: path.node.loc?.start.line
        })
      }
      function visit(fn: NodePath): void {
        if (visited.has(fn.node)) return
        visited.add(fn.node)
        fn.traverse({
          ReferencedIdentifier(ref) {
            if (ref.findParent(parent => parent.isTSType())) return
            const name = ref.node.name
            const binding = ref.scope.getBinding(name)
            const parent = ref.parentPath
            const isCallee = parent.isCallExpression() && parent.node.callee === ref.node
            const api = getVueImportName(binding?.path) ?? (isCallee ? getVueCallName(parent.node, ref.scope) : null)
            if (api === '*') {
              if (parent.isMemberExpression() && parent.node.object === ref.node) {
                const { property, computed } = parent.node
                const member = t.isStringLiteral(property) ? property.value :
                  !computed && t.isIdentifier(property) ? property.name : undefined
                if (member !== undefined && factoryApis.has(member)) {
                  replacements.set(parent, member)
                  return
                }
              }
              reject(ref, 'inject')
            } else if (api && factoryApis.has(api)) {
              replacements.set(ref, api)
            } else if (api && !(isCallee && api === 'nextTick')) {
              reject(ref, api)
            } else if (isCallee && binding) {
              const helper = getSetupFunctionPath(name, ref.scope)
              if (helper) visit(helper)
            }
          }
        })
      }
      if (factory.node.async || factory.node.generator) reject(factory, 'inject')
      else visit(factory)
      if (unsupported) unsupportedDefaults.push(fallback)
    }
  })

  for (const [path, api] of replacements) {
    path.replaceWith(t.memberExpression(t.identifier('__fmpComposition'), t.identifier(api)))
  }
  for (const path of unsupportedDefaults) {
    path.replaceWith(t.arrowFunctionExpression([], t.unaryExpression('void', t.numericLiteral(0))))
  }
  return [...warnings.values()]
}

function expandToRefsDeclarations(ast: t.File, warnings: CompositionApiWarning[]): void {
  traverseAST(ast, {
    Program(program) {
      let modified = false
      for (const statement of program.get('body')) {
        if (!statement.isVariableDeclaration()) continue
        const replacement: t.VariableDeclaration[] = []
        let stmtModified = false

        for (const declarator of statement.node.declarations) {
          const { id, init } = declarator
          if (!t.isCallExpression(init) || getVueCallName(init, program.scope) !== 'toRefs') {
            replacement.push(t.variableDeclaration(statement.node.kind, [declarator]))
            continue
          }

          const sourceArg = init.arguments[0]
          if (!t.isObjectPattern(id) || !sourceArg || !t.isIdentifier(sourceArg)) {
            warnings.push({
              api: 'toRefs',
              message: 'toRefs 仅支持 const { a, b } = toRefs(reactiveOrProps) 静态对象解构形式，其余用法已降级忽略',
              line: init.loc?.start.line
            })
            replacement.push(t.variableDeclaration(statement.node.kind, [declarator]))
            continue
          }

          let canExpand = true
          const expanded: t.VariableDeclaration[] = []
          for (const prop of id.properties) {
            if (!t.isObjectProperty(prop)) {
              canExpand = false
              break
            }
            const key = getStaticPropertyKey(prop)
            const localId = t.isIdentifier(prop.value)
              ? prop.value
              : t.isAssignmentPattern(prop.value) && t.isIdentifier(prop.value.left)
                ? prop.value.left
                : null
            if (!key || !localId) {
              canExpand = false
              break
            }
            expanded.push(
              t.variableDeclaration('const', [
                t.variableDeclarator(
                  t.identifier(localId.name),
                  t.callExpression(t.identifier('toRef'), [
                    t.identifier(sourceArg.name),
                    t.stringLiteral(key)
                  ])
                )
              ])
            )
          }

          if (!canExpand) {
            warnings.push({
              api: 'toRefs',
              message: 'toRefs 解构不支持嵌套模式或 rest 元素，已降级忽略',
              line: init.loc?.start.line
            })
            replacement.push(t.variableDeclaration(statement.node.kind, [declarator]))
            continue
          }

          replacement.push(...expanded)
          stmtModified = true
        }

        if (stmtModified) {
          statement.replaceWithMultiple(replacement)
          modified = true
        }
      }

      if (modified) program.scope.crawl()
      program.skip()
    }
  })
}

function collectBindingKinds(
  ast: t.File,
  refBindings: Set<Binding>,
  reactiveBindings: Set<Binding>,
  propBindings: Set<Binding>
): void {
  traverseAST(ast, {
    VariableDeclarator(path) {
      if (!isSetupDeclaration(path.parentPath)) return
      const { id, init } = path.node
      if (!t.isIdentifier(id) || !t.isCallExpression(init)) return
      const apiName = getVueCallName(init, path.scope)
      const binding = path.scope.getBinding(id.name)
      if (!binding || !apiName) return

      if (apiName === 'ref' || apiName === 'shallowRef' || apiName === 'customRef' || apiName === 'computed' || apiName === 'useTemplateRef') {
        refBindings.add(binding)
      } else if (apiName === 'reactive') {
        reactiveBindings.add(binding)
      } else if (apiName === 'defineProps' || apiName === 'withDefaults') {
        propBindings.add(binding)
      }
    }
  })
}

function toRefSourceRoot(node: t.Node | undefined): t.Identifier | undefined {
  if (t.isIdentifier(node)) return node
  if (!t.isMemberExpression(node)) return undefined
  if (node.computed ? !t.isStringLiteral(node.property) && !t.isNumericLiteral(node.property)
    : !t.isIdentifier(node.property)) return undefined
  return toRefSourceRoot(node.object)
}

function lowerToRefDeclarator(
  path: NodePath<t.VariableDeclarator>,
  id: t.Identifier,
  init: t.CallExpression,
  refBindings: Set<Binding>,
  reactiveBindings: Set<Binding>,
  propBindings: Set<Binding>,
  warnings: CompositionApiWarning[]
): void {
  const binding = path.scope.getBinding(id.name)

  // 1-arg getter form: toRef(() => expr) -> computed(() => expr)
  if (init.arguments.length === 1) {
    const arg = init.arguments[0]
    if (t.isArrowFunctionExpression(arg) || t.isFunctionExpression(arg)) {
      path.node.init = t.callExpression(t.identifier('computed'), [arg])
      if (binding) refBindings.add(binding)
      return
    }
    if (t.isIdentifier(arg)) {
      const targetBinding = path.scope.getBinding(arg.name)
      if (targetBinding && refBindings.has(targetBinding)) {
        path.node.init = t.callExpression(t.identifier('computed'), [
          t.arrowFunctionExpression([], t.memberExpression(t.identifier(arg.name), t.identifier('value')))
        ])
        if (binding) refBindings.add(binding)
        return
      }
    }
    if (arg && t.isExpression(arg)) {
      path.node.init = t.callExpression(t.identifier('ref'), [arg])
      if (binding) refBindings.add(binding)
      return
    }
  }

  // 2-arg (or 3-arg with defaultValue) property form: toRef(source, 'key', defaultValue?)
  if (init.arguments.length >= 2) {
    const [sourceArg, keyArg, defaultArg] = init.arguments
    const key = readStaticScriptValue(keyArg)
    const sourceRoot = toRefSourceRoot(sourceArg)
    if (!sourceRoot || !t.isExpression(sourceArg) || typeof key !== 'string') {
      warnings.push({
        api: 'toRef',
        message: 'toRef(source, key) 仅支持静态对象访问与静态字符串属性名，动态形态已降级忽略',
        line: init.loc?.start.line
      })
      return
    }

    const sourceBinding = path.scope.getBinding(sourceRoot.name)
    const isReactiveSource = Boolean(sourceBinding && reactiveBindings.has(sourceBinding))
    const isPropSource = Boolean(sourceBinding && propBindings.has(sourceBinding))

    const memberExpr = () => t.memberExpression(t.cloneNode(sourceArg, true), t.stringLiteral(key), true)
    const getterBody = defaultArg && t.isExpression(defaultArg)
      ? t.logicalExpression('??', memberExpr(), t.cloneNode(defaultArg, true))
      : memberExpr()

    const getter = t.arrowFunctionExpression([], getterBody)
    if (isReactiveSource || (sourceBinding && refBindings.has(sourceBinding) && !t.isIdentifier(sourceArg))) {
      const value = path.scope.generateUidIdentifier('value')
      const setter = t.arrowFunctionExpression([value], t.assignmentExpression('=', memberExpr(), t.cloneNode(value)))
      path.node.init = t.inherits(t.callExpression(t.identifier('computed'), [t.objectExpression([
        t.objectProperty(t.identifier('get'), getter),
        t.objectProperty(t.identifier('set'), setter)
      ])]), init)
    } else {
      path.node.init = t.inherits(t.callExpression(t.identifier('computed'), [getter]), init)
    }

    if (binding && isPropSource) {
      // props 是只读的
      for (const refPath of binding.referencePaths) {
        const parent = refPath.parentPath
        if (parent?.isMemberExpression() && parent.node.object === refPath.node) {
          const gp = parent.parentPath
          if (
            (gp?.isAssignmentExpression() && gp.node.left === parent.node) ||
            (gp?.isUpdateExpression() && gp.node.argument === parent.node)
          ) {
            warnings.push({
              api: 'toRef',
              message: `检测到对 props toRef "${id.name}" 的写入操作，小程序 properties 为只读`,
              line: gp.node.loc?.start.line
            })
          }
        }
      }
    }

    if (binding) refBindings.add(binding)
  }
}

function buildNextTickExpression(
  path: NodePath<t.CallExpression>,
  bindings: WeakMap<t.Function, t.Identifier>,
  callback?: t.Expression
): t.Expression {
  const method = t.memberExpression(t.thisExpression(), t.identifier('_nextTick'))
  let outer = path.getFunctionParent()
  let parent = outer?.getFunctionParent()
  let needsBinding = false
  while (outer && parent) {
    needsBinding ||= !outer.isArrowFunctionExpression()
    outer = parent
    parent = outer.getFunctionParent()
  }
  let callee: t.Expression = method
  if (outer && needsBinding) {
    let binding = bindings.get(outer.node)
    if (!binding) {
      binding = outer.scope.generateUidIdentifier('nextTick')
      bindings.set(outer.node, binding)
      outer.scope.push({
        id: binding,
        init: t.callExpression(t.memberExpression(method, t.identifier('bind')), [t.thisExpression()]),
        kind: 'const'
      })
    }
    callee = t.cloneNode(binding)
  }
  return t.callExpression(callee, callback ? [t.cloneNode(callback, true)] : [])
}
