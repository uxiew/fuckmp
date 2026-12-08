import type { NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { VUE3_MACROS } from '@/types/index.js'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName, loweredComposableApis } from './script-binding-utils.js'
import { loadExternalComposable, nativeComposablePageHooks, nativePageHookSources, toFunctionDeclaration, type ResolvedExternalComposable } from './script-composable-resolver.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
import { getStaticPropertyKey, readStaticScriptValue } from './script-static-value.js'
import { composableImportOrigins } from './script-setup-modules.js'

type ComposableKind = 'ref' | 'shallowRef' | 'customRef' | 'reactive' | 'computed' | 'method' | 'watcher'

interface ComposableTarget {
  fnNode: t.FunctionDeclaration
  external?: ResolvedExternalComposable
  localPath?: NodePath
  importSpecifierPath?: NodePath<t.ImportSpecifier | t.ImportDefaultSpecifier>
}

export const loweredSharedState = new WeakMap<t.CallExpression, string>()
export const loweredLifecycleHooks = new WeakSet<t.CallExpression>()

export class ComposableCodegenError extends NativeFunctionCodegenError {
  constructor(filename: string, node: t.Node, reason: string, cause?: unknown) {
    super(node.loc?.start.line,
      `无法静态编译 composable：${reason}；构建已停止。请将不支持的逻辑移到 <script setup> 顶层，或改用微信原生 Page/Component API。`,
      filename, cause)
  }
}

export function lowerLocalComposables(ast: t.File, filename: string, isPage: boolean, inputRoot: string,
  trackDependency?: (file: string, missing?: boolean) => void): string[] {
  const sources = new Set<string>()
  traverseAST(ast, {
    Program(program) {
      const loweredLocal = new Map<NodePath, Set<t.Node>>()
      const loweredImports = new Map<NodePath<t.ImportSpecifier | t.ImportDefaultSpecifier>, Set<t.Node>>()
      const utilityImports: t.ImportDeclaration[] = []
      const rememberCall = (target: ComposableTarget, call: t.CallExpression) => {
        if (target.external) sources.add(target.external.sourceFile)
        if (target.localPath) {
          const calls = loweredLocal.get(target.localPath) ?? new Set<t.Node>()
          calls.add(call.callee)
          loweredLocal.set(target.localPath, calls)
        }
        if (target.importSpecifierPath) {
          const calls = loweredImports.get(target.importSpecifierPath) ?? new Set<t.Node>()
          calls.add(call.callee)
          loweredImports.set(target.importSpecifierPath, calls)
        }
      }

      for (const statement of program.get('body')) {
        if (statement.isExpressionStatement() && t.isCallExpression(statement.node.expression)) {
          const call = statement.node.expression
          if (t.isIdentifier(call.callee) && /^use[A-Z]/.test(call.callee.name) && !getVueCallName(call, program.scope)) {
            const target = resolveComposableTarget(call.callee.name, call, program, filename, inputRoot, trackDependency)
            if (target) {
              statement.replaceWithMultiple(expandComposable(target, null, call, program, filename, isPage, utilityImports))
              rememberCall(target, call)
            }
          }
          continue
        }
        if (!statement.isVariableDeclaration()) continue
        const declarations: t.Statement[] = []
        let modified = false

        for (const { node } of statement.get('declarations')) {
          const { id, init } = node
          if (!t.isCallExpression(init) || !t.isIdentifier(init.callee) || !/^use[A-Z]/.test(init.callee.name)) {
            declarations.push(t.variableDeclaration(statement.node.kind, [node]))
            continue
          }

          if (getVueCallName(init, program.scope) !== null) {
            declarations.push(t.variableDeclaration(statement.node.kind, [node]))
            continue
          }

          const target = resolveComposableTarget(init.callee.name, init, program, filename, inputRoot, trackDependency)
          if (!target) {
            if (t.isObjectPattern(id) && program.scope.getBinding(init.callee.name)) {
              throw new ComposableCodegenError(filename, init, '只支持同 SFC 或相对路径本地模块导出的静态 composable，不支持第三方包或动态实现')
            }
            declarations.push(t.variableDeclaration(statement.node.kind, [node]))
            continue
          }

          if (!t.isObjectPattern(id) || statement.node.kind !== 'const') {
            throw new ComposableCodegenError(filename, init, '必须用 const 对返回对象进行静态解构')
          }

          declarations.push(...expandComposable(target, id, init, program, filename, isPage, utilityImports))
          modified = true
          rememberCall(target, init)
        }

        if (modified) {
          statement.replaceWithMultiple(declarations)
        }
      }

      for (const [fnPath, calls] of loweredLocal) {
        const name = fnPath.isFunctionDeclaration()
          ? fnPath.node.id?.name
          : fnPath.isVariableDeclarator() && t.isIdentifier(fnPath.node.id)
            ? fnPath.node.id.name
            : undefined
        const binding = name ? program.scope.getBinding(name) : undefined
        const unsupported = binding?.referencePaths.find(path => !calls.has(path.node))
        if (unsupported) {
          throw new ComposableCodegenError(filename, unsupported.node, '函数只可在顶层静态调用，不可作为值传递或在运行时调用')
        }
        fnPath.remove()
      }

      for (const [specPath, calls] of loweredImports) {
        const name = specPath.node.local.name
        const binding = program.scope.getBinding(name)
        const unsupported = binding?.referencePaths.find(path => !calls.has(path.node))
        if (unsupported) {
          throw new ComposableCodegenError(filename, unsupported.node, '导入的 composable 只可在顶层静态调用，不可作为值传递或在运行时调用')
        }
        const importDecl = specPath.parentPath
        specPath.remove()
        if (importDecl?.isImportDeclaration() && importDecl.node.specifiers.length === 0) {
          importDecl.remove()
        }
      }

      if (utilityImports.length) program.unshiftContainer('body', utilityImports)
      if (loweredLocal.size || loweredImports.size) program.scope.crawl()
      program.skip()
    }
  })
  return [...sources]
}

function resolveComposableTarget(
  calleeName: string,
  call: t.CallExpression,
  program: NodePath<t.Program>,
  filename: string,
  inputRoot: string,
  trackDependency?: (file: string, missing?: boolean) => void
): ComposableTarget | null {
  const binding = program.scope.getBinding(calleeName)
  const bindingPath = binding?.path
  if (!bindingPath) return null

  if (bindingPath.isFunctionDeclaration() && bindingPath.parentPath?.isProgram()) {
    return { fnNode: bindingPath.node, localPath: bindingPath }
  }

  if (bindingPath.isVariableDeclarator() && bindingPath.parentPath?.isVariableDeclaration({ kind: 'const' }) &&
    bindingPath.parentPath.parentPath?.isProgram() && bindingPath.node.init) {
    const converted = toFunctionDeclaration(calleeName, bindingPath.node.init)
    if (converted) {
      return { fnNode: converted, localPath: bindingPath }
    }
  }

  if ((bindingPath.isImportSpecifier() || bindingPath.isImportDefaultSpecifier()) &&
    bindingPath.parentPath?.isImportDeclaration()) {
    const source = bindingPath.parentPath.node.source.value
    if (!source.startsWith('.')) {
      return null
    }
    const exportName = bindingPath.isImportDefaultSpecifier()
      ? 'default'
      : t.isIdentifier(bindingPath.node.imported)
        ? bindingPath.node.imported.name
        : bindingPath.node.imported.value
    let resolved: ResolvedExternalComposable | null
    try {
      resolved = loadExternalComposable(filename, source, exportName, inputRoot, trackDependency)
    } catch (error) {
      throw new ComposableCodegenError(filename, call, `无法读取或解析本地模块 ${source}`, error)
    }
    if (!resolved) {
      throw new ComposableCodegenError(filename, call, `无法从本地模块 ${source} 解析静态 composable ${exportName}`)
    }
    return {
      fnNode: resolved.fnNode,
      external: resolved,
      importSpecifierPath: bindingPath
    }
  }

  return null
}

function getComposableVueCallKind(
  call: t.CallExpression,
  scope: Scope,
  external?: ResolvedExternalComposable
): Exclude<ComposableKind, 'method' | 'watcher'> | null {
  if (!t.isIdentifier(call.callee)) return null
  const name = getComposableVueApi(call, scope, external)

  if (name === 'ref' || name === 'shallowRef' || name === 'customRef') return name
  if (name === 'reactive') return 'reactive'
  if (name === 'computed') return 'computed'
  return null
}

const watcherNames = new Set(['watch', 'watchEffect', 'watchPostEffect', 'watchSyncEffect'])
const componentHooks = new Set(['onMounted', 'onUnmounted'])
const vueApis = new Set<string>(Object.values(VUE3_MACROS))

function getComposableVueApi(call: t.CallExpression, scope: Scope, external?: ResolvedExternalComposable): string | null {
  if (!t.isIdentifier(call.callee)) return null
  const name = call.callee.name
  if (!external) {
    const binding = scope.getBinding(name)?.path
    if (binding?.isImportSpecifier() && binding.node.importKind !== 'type' &&
      binding.parentPath.isImportDeclaration() && binding.parentPath.node.importKind !== 'type' &&
      nativePageHookSources.has(binding.parentPath.node.source.value)) {
      const imported = binding.node.imported
      const hook = t.isIdentifier(imported) ? imported.name : imported.value
      if (nativeComposablePageHooks.has(hook)) return hook
    }
    return getVueCallName(call, scope) ?? (nativeComposablePageHooks.has(name) && !binding ? name : null)
  }
  const pageHook = external.pageHookAliases.get(name)
  return external.vueAliases.get(name) ??
    (pageHook && nativeComposablePageHooks.has(pageHook) ? pageHook : null) ??
    (!external.moduleBindings.has(name) && (nativeComposablePageHooks.has(name) || vueApis.has(name)) ? name : null)
}

function expandComposable(
  target: ComposableTarget,
  pattern: t.ObjectPattern | null,
  call: t.CallExpression,
  program: NodePath<t.Program>,
  filename: string,
  isPage: boolean,
  utilityImports: t.ImportDeclaration[]
): t.Statement[] {
  const fail = (reason: string): never => { throw new ComposableCodegenError(filename, call, reason) }
  const { params, body, generator, async } = target.fnNode
  if (generator || async || params.length !== call.arguments.length ||
    !params.every(param => t.isIdentifier(param)) ||
    !call.arguments.every(arg => {
      const value = readStaticScriptValue(arg)
      return value !== undefined && (value === null || typeof value !== 'object')
    })) {
    return fail('参数必须是简单标识符，调用时必须传入对应的静态标量')
  }

  const last = body.body.at(-1)
  const returnStatement = t.isReturnStatement(last) ? last : undefined
  const returnObject = t.isObjectExpression(returnStatement?.argument) ? returnStatement.argument : undefined
  if (pattern ? !returnObject : returnStatement?.argument && !returnObject) {
    return fail('必须以返回静态对象的 return 语句结束')
  }
  const setup = body.body.slice(0, returnStatement ? -1 : undefined)

  const locals = new Map<string, ComposableKind>()
  for (const statement of setup) {
    if (t.isFunctionDeclaration(statement) && statement.id && !statement.async && !statement.generator) {
      locals.set(statement.id.name, 'method')
      continue
    }
    if (t.isExpressionStatement(statement) && t.isCallExpression(statement.expression)) {
      const api = getComposableVueApi(statement.expression, program.scope, target.external) ?? ''
      if (watcherNames.has(api) || componentHooks.has(api) || nativeComposablePageHooks.has(api)) continue
    }
    if (!t.isVariableDeclaration(statement, { kind: 'const' })) return fail('函数体只允许 const 声明、同步函数声明、顶层 watcher 或受支持的生命周期注册和最终 return')
    for (const { id, init } of statement.declarations) {
      if (!t.isIdentifier(id) || !init) return fail('局部声明必须是简单标识符')
      const kind = t.isCallExpression(init)
        ? getComposableVueCallKind(init, program.scope, target.external)
        : null
      if (kind) {
        if (!t.isCallExpression(init) || init.arguments.length !== 1 ||
          (kind === 'computed' && !t.isArrowFunctionExpression(init.arguments[0])) ||
          (kind === 'customRef' && !t.isExpression(init.arguments[0]))) {
          return fail('响应式调用只接受一个初始值或无参 getter')
        }
        locals.set(id.name, kind)
      } else if (t.isArrowFunctionExpression(init) && !init.async) {
        locals.set(id.name, 'method')
      } else if (t.isCallExpression(init) && watcherNames.has(getComposableVueApi(init, program.scope, target.external) ?? '')) {
        locals.set(id.name, 'watcher')
      } else {
        return fail('局部值只支持响应式状态、同步箭头函数或 watcher 停止句柄')
      }
    }
  }

  const returned = new Map<string, string>()
  for (const prop of returnObject?.properties ?? []) {
    if (!t.isObjectProperty(prop) || !t.isIdentifier(prop.value) ||
      (!locals.has(prop.value.name) && !target.external?.sharedState.has(prop.value.name))) {
      return fail('返回对象的每个值必须是局部绑定或模块级、以静态值初始化的 const ref/reactive')
    }
    const key = getStaticPropertyKey(prop)
    if (key === undefined || returned.has(key)) return fail('返回对象的键必须为唯一的静态名称')
    returned.set(key, prop.value.name)
  }

  const outputs = new Map<string, string>()
  for (const prop of pattern?.properties ?? []) {
    if (!t.isObjectProperty(prop) || !t.isIdentifier(prop.value)) return fail('解构不支持嵌套、默认值或 rest')
    const key = getStaticPropertyKey(prop)
    const source = key === undefined ? undefined : returned.get(key)
    if (source === undefined || outputs.has(source)) return fail('解构必须指向不同的已返回绑定')
    outputs.set(source, prop.value.name)
  }

  const isolated = t.file(t.program([t.cloneNode(target.fnNode, true)]))
  const reserved = new Set<string>()
  t.traverseFast(isolated, node => { if (t.isIdentifier(node)) reserved.add(node.name) })
  const utilityIds = new Map<string, t.Identifier>()
  const result: t.Statement[] = []
  traverseAST(isolated, {
    FunctionDeclaration(copy) {
      const vueCallees = new Set<t.Node>()
      const watcherCalls = new Set<t.CallExpression>()
      const hookCalls = new Set<t.CallExpression>()
      const initializers = new Map<string, t.Expression>()
      const registerCall = (registration: t.CallExpression) => {
        let api = getComposableVueApi(registration, program.scope, target.external)
        if (!api || !t.isIdentifier(registration.callee) || copy.scope.getBinding(registration.callee.name)) {
          return fail('watcher 或生命周期必须是静态调用')
        }
        if (watcherNames.has(api)) {
          watcherCalls.add(registration)
        } else {
          if (nativeComposablePageHooks.has(api) && !isPage) return fail(`${api} 仅支持原生 Page`)
          const callback = registration.arguments[0]
          if (registration.arguments.length !== 1 || (!t.isFunctionExpression(callback) &&
            !t.isArrowFunctionExpression(callback) && !(t.isIdentifier(callback) && locals.get(callback.name) === 'method'))) {
            return fail(`${api} 需要一个内联函数或本地同步方法作为回调`)
          }
          hookCalls.add(registration)
          loweredLifecycleHooks.add(registration)
          registration.loc = call.loc ?? null
          if (isPage && api === 'onMounted') api = 'onReady'
          else if (isPage && api === 'onUnmounted') api = 'onUnload'
        }
        registration.callee = t.identifier(api)
        loweredComposableApis.set(registration, api)
        vueCallees.add(registration.callee)
      }
      for (const statement of copy.node.body.body.slice(0, setup.length)) {
        if (t.isFunctionDeclaration(statement)) continue
        if (t.isExpressionStatement(statement) && t.isCallExpression(statement.expression)) {
          registerCall(statement.expression)
          continue
        }
        if (!t.isVariableDeclaration(statement)) return fail('函数体只允许 const 声明和最终 return')
        for (const { id, init } of statement.declarations) {
          if (!t.isIdentifier(id) || !init) return fail('局部声明必须是简单标识符')
          initializers.set(id.name, init)
          if (t.isCallExpression(init)) {
            if (locals.get(id.name) === 'watcher') registerCall(init)
            else if (!t.isIdentifier(init.callee) || copy.scope.getBinding(init.callee.name)) {
              return fail('响应式 API 必须是静态调用')
            } else vueCallees.add(init.callee)
          }
        }
      }
      if (returnStatement) copy.get('body').get('body').at(-1)?.remove()

      const ids = new Map<string, t.Identifier>()
      for (const name of locals.keys()) {
        const label = outputs.get(name)
        ids.set(name, label ? t.identifier(label) : program.scope.generateUidIdentifier(name))
        const local = copy.scope.getBinding(name)
        if (!local || local.constantViolations.length) {
          return fail('不支持重绑局部值')
        }
      }
      const sharedIds = new Map<string, t.Identifier>()
      const getSharedId = (name: string) => {
        const state = target.external?.sharedState.get(name)
        if (!state) return undefined
        const previous = sharedIds.get(name)
        if (previous) return previous
        const label = outputs.get(name)
        const id = label ? t.identifier(label) : program.scope.generateUidIdentifier(name)
        const init = t.callExpression(t.identifier(state.kind), [t.valueToNode(state.value)])
        loweredComposableApis.set(init, state.kind)
        loweredSharedState.set(init, state.key)
        sharedIds.set(name, id)
        result.push(t.variableDeclaration('const', [t.variableDeclarator(id, init)]))
        return id
      }
      for (const name of outputs.keys()) {
        if (!locals.has(name)) getSharedId(name)
      }

      const argumentValues = new Map(params.map((param, index) => [
        (param as t.Identifier).name, t.valueToNode(readStaticScriptValue(call.arguments[index]))
      ]))
      if (params.some(param => !copy.scope.getBinding((param as t.Identifier).name)?.constant)) {
        return fail('不支持修改 composable 参数')
      }

      copy.traverse({
        CallExpression(path) {
          if (!t.isIdentifier(path.node.callee) || path.scope.getBinding(path.node.callee.name)) return
          if (getComposableVueApi(path.node, program.scope, target.external) === 'onWatcherCleanup') {
            path.node.callee = t.identifier('onWatcherCleanup')
            vueCallees.add(path.node.callee)
          }
        },
        ReferencedIdentifier(path) {
          if (vueCallees.has(path.node)) return
          const { name } = path.node
          const binding = path.scope.getBinding(name)
          if (binding && binding.scope !== copy.scope) return
          const arg = binding ? argumentValues.get(name) : undefined
          if (arg) {
            path.replaceWith(t.cloneNode(arg, true))
            return
          }
          const id = binding ? ids.get(name) : getSharedId(name)
          const localKind = binding ? locals.get(name) : target.external?.sharedState.get(name)?.kind
          if (!id && !binding) {
            const imported = target.external?.utilityImports.get(name)
            if (imported && target.external) {
              let alias = utilityIds.get(name)
              if (!alias) {
                do { alias = program.scope.generateUidIdentifier(name) } while (reserved.has(alias.name))
                utilityIds.set(name, alias)
                const specifier = t.cloneNode(imported.specifier)
                specifier.local = t.cloneNode(alias)
                const declaration = t.importDeclaration([specifier], t.stringLiteral(imported.source))
                declaration.loc = call.loc ?? null
                composableImportOrigins.set(declaration, target.external.sourceFile)
                utilityImports.push(declaration)
              }
              path.replaceWith(t.cloneNode(alias))
              path.skip()
              return
            }
            if (target.external?.moduleBindings.has(name) ||
              (name === 'console' ? !target.external && program.scope.hasBinding(name, { noGlobals: true }) :
                !['Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON', 'wx'].includes(name))) {
              fail(`不能捕获外部绑定：${name}`)
            }
            return
          }
          const parent = path.parentPath
          const source = parent.isArrayExpression() ? parent : path
          const watchCall = source.parentPath
          if (id && localKind === 'method' && parent.isCallExpression() && hookCalls.has(parent.node) &&
            parent.node.arguments[0] === path.node) {
            const args = path.scope.generateUidIdentifier('args')
            const methodCall = t.callExpression(t.memberExpression(t.thisExpression(), t.cloneNode(id)), [t.spreadElement(args)])
            path.replaceWith(t.arrowFunctionExpression([t.restElement(args)], methodCall))
            path.skip()
          } else if (id && watchCall?.isCallExpression() && watcherCalls.has(watchCall.node) &&
            watchCall.node.arguments[0] === source.node && localKind !== 'method' && localKind !== 'watcher') {
            if (id.name !== name) path.replaceWith(t.cloneNode(id))
            path.skip()
          } else if (id && (localKind === 'method' || localKind === 'watcher') &&
            parent.isCallExpression() && parent.node.callee === path.node) {
            path.replaceWith(t.memberExpression(t.thisExpression(), t.cloneNode(id)))
          } else if (id && (localKind === 'ref' || localKind === 'shallowRef' || localKind === 'customRef') &&
            parent.isMemberExpression() && parent.node.object === path.node &&
            !parent.node.computed && t.isIdentifier(parent.node.property, { name: 'value' })) {
            path.replaceWith(t.memberExpression(t.thisExpression(), t.cloneNode(id)))
          } else if (id && localKind === 'reactive') {
            path.replaceWith(t.memberExpression(t.thisExpression(), t.cloneNode(id)))
          } else if (id && localKind === 'computed' && parent.isMemberExpression() && parent.node.object === path.node &&
            !parent.node.computed && t.isIdentifier(parent.node.property, { name: 'value' })) {
            path.replaceWith(t.memberExpression(t.thisExpression(), t.cloneNode(id)))
          } else {
            fail(`只支持通过 .value 访问 composable 的局部 ref/computed，或直接访问局部 reactive：${name}`)
          }
        }
      })

      for (const statement of copy.node.body.body) {
        if (t.isFunctionDeclaration(statement) && statement.id) {
          const id = ids.get(statement.id.name)
          if (!id) return fail('函数声明必须是具名同步函数')
          const method = t.functionExpression(null, statement.params, statement.body)
          if (statement.returnType) method.returnType = statement.returnType
          if (statement.typeParameters) method.typeParameters = statement.typeParameters
          result.push(t.variableDeclaration('const', [t.variableDeclarator(id, method)]))
          continue
        }
        if (t.isExpressionStatement(statement)) {
          result.push(statement)
          continue
        }
        if (!t.isVariableDeclaration(statement)) return fail('函数体只允许 const 声明和最终 return')
        for (const declaration of statement.declarations) {
          if (!t.isIdentifier(declaration.id)) return fail('局部声明必须是简单标识符')
          const name = declaration.id.name
          const init = initializers.get(name)
          const kind = locals.get(name)
          if (kind === 'ref' || kind === 'shallowRef') {
            if (!t.isCallExpression(init)) return fail('响应式调用只接受一个初始值或无参 getter')
            const value = readStaticScriptValue(init.arguments[0])
            if (value === undefined) {
              fail('composable 的 ref 初始值必须是静态字面量')
            }
            declaration.init = t.callExpression(t.identifier(kind), [t.valueToNode(value)])
            loweredComposableApis.set(declaration.init, kind)
          } else if (kind === 'customRef' && t.isCallExpression(init)) {
            declaration.init = t.callExpression(t.identifier(kind), init.arguments)
            loweredComposableApis.set(declaration.init, kind)
          } else if (kind === 'reactive') {
            const value = t.isCallExpression(init) ? readStaticScriptValue(init.arguments[0]) : undefined
            if (value === undefined || value === null || typeof value !== 'object') {
              fail('composable 的 reactive 初始值必须是静态对象或数组')
            }
            declaration.init = t.callExpression(t.identifier('reactive'), [t.valueToNode(value)])
            loweredComposableApis.set(declaration.init, 'reactive')
          } else if (kind === 'computed' && t.isCallExpression(init)) {
            const getterArg = init.arguments[0]
            if (!getterArg || !t.isArrowFunctionExpression(getterArg) || getterArg.params.length !== 0) {
              return fail('computed getter 必须是无参箭头函数')
            }
            declaration.init = t.callExpression(t.identifier('computed'), [getterArg])
            loweredComposableApis.set(declaration.init, 'computed')
          }
          const id = ids.get(name)
          if (!id) return fail('局部声明必须是简单标识符')
          declaration.id = id
          result.push(t.variableDeclaration('const', [declaration]))
        }
      }
      copy.skip()
    }
  })

  return result
}
