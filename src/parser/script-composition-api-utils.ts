/**
 * Vue 3.5 Composition API 辅助函数 AST 原生降级与映射工具。
 *
 * 在 lowerMacroReferences 之前执行：
 * - 支持静态等价/原生近似的 API 直接降级为原生 ref/computed/表达式/wx.nextTick
 * - 不支持的 Composition API 收集显式 warning，避免静默失效
 */

import type { Binding, NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import { getStaticPropertyKey, readStaticScriptValue } from './script-static-value.js'

export interface CompositionApiWarning {
  api: string
  message: string
  line?: number | undefined
}

const UNSUPPORTED_COMPOSITION_APIS: Record<string, string> = {
  shallowReactive: 'shallowReactive 依赖浅层 Proxy 语义，原生薄桥未提供等价实现，已降级忽略',
  shallowReadonly: 'shallowReadonly 依赖只读代理语义，原生薄桥未提供等价实现，已降级忽略',
  triggerRef: 'triggerRef 依赖 Vue 手动依赖触发调度，原生薄桥不支持，已降级忽略',
  customRef: 'customRef 依赖 Vue track/trigger 运行时调度，原生目标不支持，已降级忽略',
  effectScope: 'effectScope 依赖 Vue effect 作用域运行时，原生目标不支持，已降级忽略',
  getCurrentScope: 'getCurrentScope 依赖 Vue effect 作用域运行时，原生目标不支持，已降级忽略',
  onScopeDispose: 'onScopeDispose 依赖 Vue effect 作用域运行时，原生目标不支持，已降级忽略',
  getCurrentInstance: 'getCurrentInstance 依赖 Vue 运行时组件实例，原生小程序无等价实例对象，已降级忽略',
  useSlots: 'useSlots 依赖运行时 VNode slots 对象，原生小程序仅支持模板静态 <slot>，已降级忽略',
  useAttrs: 'useAttrs 依赖运行时透传 attrs 对象，原生小程序组件不支持透传未知属性，已降级忽略',
  isReactive: 'isReactive 依赖 Vue 响应式代理标记，原生薄桥未提供完整标记，已降级忽略',
  isReadonly: 'isReadonly 依赖 Vue 只读代理标记，原生薄桥未提供完整标记，已降级忽略',
  onErrorCaptured: 'onErrorCaptured 无对应微信小程序单组件错误捕获生命周期，已降级忽略',
  onRenderTracked: 'onRenderTracked 依赖 Vue 渲染追踪调试钩子，原生目标不支持，已降级忽略',
  onRenderTriggered: 'onRenderTriggered 依赖 Vue 渲染触发调试钩子，原生目标不支持，已降级忽略',
  onServerPrefetch: 'onServerPrefetch 仅适用于 SSR 环境，原生小程序目标不支持，已降级忽略'
}

export function lowerCompositionApiHelpers(ast: t.File, shallowRefs: WeakSet<t.CallExpression>): CompositionApiWarning[] {
  const warnings: CompositionApiWarning[] = []

  // 第一步：展开 const { a, b } = toRefs(source) 为独立的 toRef 声明
  expandToRefsDeclarations(ast, warnings)

  // 第二步：收集顶层绑定种类（ref/computed/reactive/props）
  const refBindings = new Set<Binding>()
  const reactiveBindings = new Set<Binding>()
  const propBindings = new Set<Binding>()
  const readonlyRefBindings = new Set<Binding>()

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
        const binding = path.scope.getBinding(id.name)
        if (binding) refBindings.add(binding)
        return
      }

      if (apiName === 'toRef') {
        lowerToRefDeclarator(path, id, init, refBindings, reactiveBindings, propBindings, warnings)
        return
      }

      if (apiName === 'readonly') {
        lowerReadonlyDeclarator(path, id, init, refBindings, reactiveBindings, readonlyRefBindings, warnings)
      }
    }
  })

  // 第四步：处理表达式级辅助函数（unref / toValue / isRef / toRaw / markRaw / nextTick）与不支持 API warning
  traverseAST(ast, {
    CallExpression(path) {
      const apiName = getVueCallName(path.node, path.scope)
      if (!apiName) return

      if (apiName in UNSUPPORTED_COMPOSITION_APIS) {
        const msg = UNSUPPORTED_COMPOSITION_APIS[apiName]
        if (msg) {
          warnings.push({
            api: apiName,
            message: msg,
            line: path.node.loc?.start.line
          })
        }
        return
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
        path.replaceWith(buildUnrefRuntimeCall(arg))
        return
      }

      if (apiName === 'toValue') {
        const arg = path.node.arguments[0]
        if (!arg || !t.isExpression(arg)) return
        if (t.isArrowFunctionExpression(arg) && arg.params.length === 0 && t.isExpression(arg.body)) {
          path.replaceWith(t.cloneNode(arg.body, true))
          return
        }
        if (t.isArrowFunctionExpression(arg) || t.isFunctionExpression(arg)) {
          const fnBody = t.isBlockStatement(arg.body)
            ? arg.body
            : t.blockStatement([t.returnStatement(arg.body)])
          path.replaceWith(t.callExpression(t.functionExpression(null, [], fnBody), []))
          return
        }
        if (t.isIdentifier(arg)) {
          const binding = path.scope.getBinding(arg.name)
          if (binding && refBindings.has(binding)) {
            path.replaceWith(t.memberExpression(t.cloneNode(arg), t.identifier('value')))
            return
          }
        }
        path.replaceWith(buildToValueRuntimeCall(arg))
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
        path.replaceWith(buildIsRefRuntimeCall(arg))
        return
      }

      if (apiName === 'markRaw') {
        const arg = path.node.arguments[0]
        if (arg && t.isExpression(arg)) {
          path.replaceWith(t.cloneNode(arg, true))
        }
        return
      }

      if (apiName === 'toRaw') {
        const arg = path.node.arguments[0]
        if (!arg || !t.isExpression(arg)) return
        if (t.isIdentifier(arg)) {
          const binding = path.scope.getBinding(arg.name)
          if (binding && refBindings.has(binding)) {
            path.replaceWith(t.memberExpression(t.cloneNode(arg), t.identifier('value')))
            return
          }
        }
        path.replaceWith(t.cloneNode(arg, true))
        return
      }

      if (apiName === 'nextTick') {
        const arg = path.node.arguments[0]
        path.replaceWith(buildNextTickExpression(arg && t.isExpression(arg) ? arg : undefined))
      }
    }
  })

  // 检查对 readonly 绑定的写入操作并给出 warning
  if (readonlyRefBindings.size > 0) {
    traverseAST(ast, {
      AssignmentExpression(path) {
        const left = path.node.left
        if (t.isMemberExpression(left) && t.isIdentifier(left.object)) {
          const binding = path.scope.getBinding(left.object.name)
          if (binding && readonlyRefBindings.has(binding)) {
            warnings.push({
              api: 'readonly',
              message: `检测到对 readonly 绑定 "${left.object.name}" 的写入操作，原生目标下 readonly 为只读视图`,
              line: path.node.loc?.start.line
            })
          }
        }
      }
    })
  }

  return warnings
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

      if (apiName === 'ref' || apiName === 'shallowRef' || apiName === 'computed') {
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

function lowerReadonlyDeclarator(
  path: NodePath<t.VariableDeclarator>,
  id: t.Identifier,
  init: t.CallExpression,
  refBindings: Set<Binding>,
  reactiveBindings: Set<Binding>,
  readonlyRefBindings: Set<Binding>,
  warnings: CompositionApiWarning[]
): void {
  const arg = init.arguments[0]
  const binding = path.scope.getBinding(id.name)
  if (!arg || !t.isExpression(arg)) {
    warnings.push({
      api: 'readonly',
      message: 'readonly 缺少目标参数，已降级忽略',
      line: init.loc?.start.line
    })
    return
  }

  if (t.isIdentifier(arg)) {
    const targetBinding = path.scope.getBinding(arg.name)
    if (targetBinding && refBindings.has(targetBinding)) {
      path.node.init = t.callExpression(t.identifier('computed'), [
        t.arrowFunctionExpression([], t.memberExpression(t.identifier(arg.name), t.identifier('value')))
      ])
      if (binding) {
        refBindings.add(binding)
        readonlyRefBindings.add(binding)
      }
      return
    }
    if (targetBinding && reactiveBindings.has(targetBinding)) {
      path.node.init = t.callExpression(t.identifier('computed'), [
        t.arrowFunctionExpression([], t.identifier(arg.name))
      ])
      if (binding) {
        refBindings.add(binding)
        readonlyRefBindings.add(binding)
      }
      return
    }
  }

  if (readStaticScriptValue(arg) !== undefined) {
    path.node.init = arg
    if (binding) readonlyRefBindings.add(binding)
    return
  }

  warnings.push({
    api: 'readonly',
    message: 'readonly 仅支持包装已有 ref/reactive 或静态字面量，动态表达式已降级忽略',
    line: init.loc?.start.line
  })
}

function buildUnrefRuntimeCall(arg: t.Expression): t.CallExpression {
  const v = t.identifier('__v')
  return t.callExpression(
    t.arrowFunctionExpression(
      [v],
      t.conditionalExpression(
        t.logicalExpression(
          '&&',
          v,
          t.logicalExpression(
            '||',
            t.memberExpression(v, t.identifier('_isRef')),
            t.memberExpression(v, t.identifier('_isComputed'))
          )
        ),
        t.memberExpression(v, t.identifier('value')),
        v
      )
    ),
    [t.cloneNode(arg, true)]
  )
}

function buildToValueRuntimeCall(arg: t.Expression): t.CallExpression {
  const v = t.identifier('__v')
  return t.callExpression(
    t.arrowFunctionExpression(
      [v],
      t.conditionalExpression(
        t.binaryExpression('===', t.unaryExpression('typeof', v), t.stringLiteral('function')),
        t.callExpression(v, []),
        t.conditionalExpression(
          t.logicalExpression(
            '&&',
            v,
            t.logicalExpression(
              '||',
              t.memberExpression(v, t.identifier('_isRef')),
              t.memberExpression(v, t.identifier('_isComputed'))
            )
          ),
          t.memberExpression(v, t.identifier('value')),
          v
        )
      )
    ),
    [t.cloneNode(arg, true)]
  )
}

function buildIsRefRuntimeCall(arg: t.Expression): t.CallExpression {
  const v = t.identifier('__v')
  return t.callExpression(
    t.arrowFunctionExpression(
      [v],
      t.callExpression(t.identifier('Boolean'), [
        t.logicalExpression(
          '&&',
          v,
          t.logicalExpression(
            '||',
            t.memberExpression(v, t.identifier('_isRef')),
            t.memberExpression(v, t.identifier('_isComputed'))
          )
        )
      ])
    ),
    [t.cloneNode(arg, true)]
  )
}

function buildNextTickExpression(callback?: t.Expression): t.Expression {
  const hasWxNextTick = t.logicalExpression(
    '&&',
    t.binaryExpression('!==', t.unaryExpression('typeof', t.identifier('wx')), t.stringLiteral('undefined')),
    t.binaryExpression(
      '===',
      t.unaryExpression('typeof', t.memberExpression(t.identifier('wx'), t.identifier('nextTick'))),
      t.stringLiteral('function')
    )
  )

  if (callback) {
    return t.conditionalExpression(
      hasWxNextTick,
      t.callExpression(t.memberExpression(t.identifier('wx'), t.identifier('nextTick')), [t.cloneNode(callback, true)]),
      t.callExpression(
        t.memberExpression(
          t.callExpression(t.memberExpression(t.identifier('Promise'), t.identifier('resolve')), []),
          t.identifier('then')
        ),
        [t.cloneNode(callback, true)]
      )
    )
  }

  const resolveId = t.identifier('__resolve')
  return t.newExpression(t.identifier('Promise'), [
    t.arrowFunctionExpression(
      [resolveId],
      t.conditionalExpression(
        hasWxNextTick,
        t.callExpression(t.memberExpression(t.identifier('wx'), t.identifier('nextTick')), [resolveId]),
        t.callExpression(
          t.memberExpression(
            t.callExpression(t.memberExpression(t.identifier('Promise'), t.identifier('resolve')), []),
            t.identifier('then')
          ),
          [resolveId]
        )
      )
    )
  ])
}
