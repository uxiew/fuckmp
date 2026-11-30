import type { NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName } from './script-binding-utils.js'
import { loadExternalComposable, toFunctionDeclaration } from './script-composable-resolver.js'
import { getStaticPropertyKey, readStaticScriptValue } from './script-static-value.js'

type ComposableKind = 'ref' | 'shallowRef' | 'reactive' | 'computed' | 'method' | 'watcher'

interface ComposableTarget {
  fnNode: t.FunctionDeclaration
  vueAliases?: Map<string, string>
  localPath?: NodePath
  importSpecifierPath?: NodePath<t.ImportSpecifier | t.ImportDefaultSpecifier>
  bindingName: string
}

export function lowerLocalComposables(ast: t.File, filename: string): void {
  traverseAST(ast, {
    Program(program) {
      const loweredLocal = new Map<NodePath, Set<t.Node>>()
      const loweredImports = new Map<NodePath<t.ImportSpecifier | t.ImportDefaultSpecifier>, Set<t.Node>>()

      for (const statement of program.get('body')) {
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

          const target = resolveComposableTarget(init.callee.name, init, program, filename)
          if (!target) {
            if (t.isObjectPattern(id) && program.scope.getBinding(init.callee.name)) {
              throw composableError(filename, init, '只支持同 SFC 或相对路径本地模块导出的静态 composable，不支持第三方包或动态实现')
            }
            declarations.push(t.variableDeclaration(statement.node.kind, [node]))
            continue
          }

          if (!t.isObjectPattern(id) || statement.node.kind !== 'const') {
            throw composableError(filename, init, '必须用 const 对返回对象进行静态解构')
          }

          declarations.push(...expandComposable(target, id, init, program, filename))
          modified = true

          if (target.localPath) {
            const calls = loweredLocal.get(target.localPath) ?? new Set<t.Node>()
            calls.add(init.callee)
            loweredLocal.set(target.localPath, calls)
          }
          if (target.importSpecifierPath) {
            const calls = loweredImports.get(target.importSpecifierPath) ?? new Set<t.Node>()
            calls.add(init.callee)
            loweredImports.set(target.importSpecifierPath, calls)
          }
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
        if (binding?.referencePaths.some(path => !calls.has(path.node))) {
          throw composableError(filename, fnPath.node, '函数只可在顶层静态调用，不可作为值传递或在运行时调用')
        }
        fnPath.remove()
      }

      for (const [specPath, calls] of loweredImports) {
        const name = specPath.node.local.name
        const binding = program.scope.getBinding(name)
        if (binding?.referencePaths.some(path => !calls.has(path.node))) {
          throw composableError(filename, specPath.node, '导入的 composable 只可在顶层静态调用，不可作为值传递或在运行时调用')
        }
        const importDecl = specPath.parentPath
        specPath.remove()
        if (importDecl?.isImportDeclaration() && importDecl.node.specifiers.length === 0) {
          importDecl.remove()
        }
      }

      if (loweredLocal.size || loweredImports.size) program.scope.crawl()
      program.skip()
    }
  })
}

function resolveComposableTarget(
  calleeName: string,
  call: t.CallExpression,
  program: NodePath<t.Program>,
  filename: string
): ComposableTarget | null {
  const binding = program.scope.getBinding(calleeName)
  const bindingPath = binding?.path
  if (!bindingPath) return null

  if (bindingPath.isFunctionDeclaration() && bindingPath.parentPath?.isProgram()) {
    return { fnNode: bindingPath.node, localPath: bindingPath, bindingName: calleeName }
  }

  if (bindingPath.isVariableDeclarator() && bindingPath.parentPath?.isVariableDeclaration({ kind: 'const' }) &&
    bindingPath.parentPath.parentPath?.isProgram() && bindingPath.node.init) {
    const converted = toFunctionDeclaration(calleeName, bindingPath.node.init)
    if (converted) {
      return { fnNode: converted, localPath: bindingPath, bindingName: calleeName }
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
    const resolved = loadExternalComposable(filename, source, exportName)
    if (!resolved) {
      throw composableError(filename, call, `无法从本地模块 ${source} 解析静态 composable ${exportName}`)
    }
    return {
      fnNode: resolved.fnNode,
      vueAliases: resolved.vueAliases,
      importSpecifierPath: bindingPath,
      bindingName: calleeName
    }
  }

  return null
}

function getComposableVueCallKind(
  call: t.CallExpression,
  scope: Scope,
  vueAliases?: Map<string, string>
): Exclude<ComposableKind, 'method' | 'watcher'> | null {
  if (!t.isIdentifier(call.callee)) return null
  const name = getComposableVueApi(call, scope, vueAliases)

  if (name === 'ref' || name === 'shallowRef') return name
  if (name === 'reactive') return 'reactive'
  if (name === 'computed') return 'computed'
  return null
}

const watcherNames = new Set(['watch', 'watchEffect', 'watchPostEffect', 'watchSyncEffect'])

function getComposableVueApi(call: t.CallExpression, scope: Scope, aliases?: Map<string, string>): string | null {
  if (!t.isIdentifier(call.callee)) return null
  return aliases ? aliases.get(call.callee.name) ?? getVueCallName(call, scope) : getVueCallName(call, scope)
}

function expandComposable(
  target: ComposableTarget,
  pattern: t.ObjectPattern,
  call: t.CallExpression,
  program: NodePath<t.Program>,
  filename: string
): t.Statement[] {
  const fail = (reason: string): never => { throw composableError(filename, call, reason) }
  const { params, body, generator, async } = target.fnNode
  if (generator || async || params.length !== call.arguments.length ||
    !params.every(param => t.isIdentifier(param)) ||
    !call.arguments.every(arg => {
      const value = readStaticScriptValue(arg)
      return value !== undefined && (value === null || typeof value !== 'object')
    })) {
    return fail('参数必须是简单标识符，调用时必须传入对应的静态标量')
  }

  const returnStatement = body.body.at(-1)
  if (!t.isReturnStatement(returnStatement) || !t.isObjectExpression(returnStatement.argument)) {
    return fail('必须以返回静态对象的 return 语句结束')
  }

  const locals = new Map<string, ComposableKind>()
  for (const statement of body.body.slice(0, -1)) {
    if (t.isFunctionDeclaration(statement) && statement.id && !statement.async && !statement.generator) {
      locals.set(statement.id.name, 'method')
      continue
    }
    if (t.isExpressionStatement(statement) && t.isCallExpression(statement.expression) &&
      watcherNames.has(getComposableVueApi(statement.expression, program.scope, target.vueAliases) ?? '')) continue
    if (!t.isVariableDeclaration(statement, { kind: 'const' })) return fail('函数体只允许 const 声明、同步函数声明、顶层 watcher 注册和最终 return')
    for (const { id, init } of statement.declarations) {
      if (!t.isIdentifier(id) || !init) return fail('局部声明必须是简单标识符')
      const kind = t.isCallExpression(init)
        ? getComposableVueCallKind(init, program.scope, target.vueAliases)
        : null
      if (kind === 'ref' || kind === 'shallowRef' || kind === 'reactive' || kind === 'computed') {
        if (!t.isCallExpression(init) || init.arguments.length !== 1 ||
          (kind === 'computed' && !t.isArrowFunctionExpression(init.arguments[0]))) {
          return fail('响应式调用只接受一个初始值或无参 getter')
        }
        locals.set(id.name, kind)
      } else if (t.isArrowFunctionExpression(init) && !init.async) {
        locals.set(id.name, 'method')
      } else if (t.isCallExpression(init) && watcherNames.has(getComposableVueApi(init, program.scope, target.vueAliases) ?? '')) {
        locals.set(id.name, 'watcher')
      } else {
        return fail('局部值只支持响应式状态、同步箭头函数或 watcher 停止句柄')
      }
    }
  }

  const returned = new Map<string, string>()
  for (const prop of returnStatement.argument.properties) {
    if (!t.isObjectProperty(prop) || !t.isIdentifier(prop.value) || !locals.has(prop.value.name)) {
      return fail('返回对象的每个值必须是已声明的局部绑定')
    }
    const key = getStaticPropertyKey(prop)
    if (key === undefined || returned.has(key)) return fail('返回对象的键必须为唯一的静态名称')
    returned.set(key, prop.value.name)
  }

  const outputs = new Map<string, string>()
  for (const prop of pattern.properties) {
    if (!t.isObjectProperty(prop) || !t.isIdentifier(prop.value)) return fail('解构不支持嵌套、默认值或 rest')
    const key = getStaticPropertyKey(prop)
    const source = key === undefined ? undefined : returned.get(key)
    if (source === undefined || outputs.has(source)) return fail('解构必须指向不同的已返回绑定')
    outputs.set(source, prop.value.name)
  }

  const isolated = t.file(t.program([t.cloneNode(target.fnNode, true)]))
  const result: t.Statement[] = []
  traverseAST(isolated, {
    FunctionDeclaration(copy) {
      const lastStatement = copy.get('body').get('body').at(-1)
      if (!lastStatement) return fail('必须以返回静态对象的 return 语句结束')
      const vueCallees = new Set<t.Node>()
      const watcherCalls = new Set<t.CallExpression>()
      const initializers = new Map<string, t.Expression>()
      const registerWatcher = (watcher: t.CallExpression) => {
        const api = getComposableVueApi(watcher, program.scope, target.vueAliases)
        if (!api || !t.isIdentifier(watcher.callee) || copy.scope.getBinding(watcher.callee.name)) {
          return fail('watcher 必须是来自 Vue 的静态调用')
        }
        watcher.callee = t.identifier(api)
        vueCallees.add(watcher.callee)
        watcherCalls.add(watcher)
      }
      for (const statement of copy.node.body.body.slice(0, -1)) {
        if (t.isFunctionDeclaration(statement)) continue
        if (t.isExpressionStatement(statement) && t.isCallExpression(statement.expression)) {
          registerWatcher(statement.expression)
          continue
        }
        if (!t.isVariableDeclaration(statement)) return fail('函数体只允许 const 声明和最终 return')
        for (const { id, init } of statement.declarations) {
          if (!t.isIdentifier(id) || !init) return fail('局部声明必须是简单标识符')
          initializers.set(id.name, init)
          if (t.isCallExpression(init)) {
            if (locals.get(id.name) === 'watcher') registerWatcher(init)
            else vueCallees.add(init.callee)
          }
        }
      }
      lastStatement.remove()

      const ids = new Map<string, t.Identifier>()
      for (const name of locals.keys()) {
        const label = outputs.get(name)
        ids.set(name, label ? t.identifier(label) : program.scope.generateUidIdentifier(name))
        const local = copy.scope.getBinding(name)
        if (!local || local.constantViolations.length) {
          return fail('不支持重绑局部值')
        }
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
          if (getComposableVueApi(path.node, program.scope, target.vueAliases) === 'onWatcherCleanup') {
            path.node.callee = t.identifier('onWatcherCleanup')
            vueCallees.add(path.node.callee)
          }
        },
        ReferencedIdentifier(path) {
          const { name } = path.node
          const binding = path.scope.getBinding(name)
          if (!binding) {
            if (!vueCallees.has(path.node) && !['Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON'].includes(name)) {
              fail(`不能捕获外部绑定：${name}`)
            }
            return
          }
          if (binding.scope !== copy.scope) return
          const arg = argumentValues.get(name)
          if (arg) {
            path.replaceWith(t.cloneNode(arg, true))
            return
          }
          const id = ids.get(name)
          const localKind = locals.get(name)
          const parent = path.parentPath
          const source = parent.isArrayExpression() ? parent : path
          const watchCall = source.parentPath
          if (id && watchCall?.isCallExpression() && watcherCalls.has(watchCall.node) &&
            watchCall.node.arguments[0] === source.node && localKind !== 'method' && localKind !== 'watcher') {
            if (id.name !== name) path.replaceWith(t.cloneNode(id))
            path.skip()
          } else if (id && (localKind === 'method' || localKind === 'watcher') &&
            parent.isCallExpression() && parent.node.callee === path.node) {
            path.replaceWith(t.memberExpression(t.thisExpression(), t.cloneNode(id)))
          } else if (id && (localKind === 'ref' || localKind === 'shallowRef') && parent.isMemberExpression() && parent.node.object === path.node &&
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
          } else if (kind === 'reactive') {
            const value = t.isCallExpression(init) ? readStaticScriptValue(init.arguments[0]) : undefined
            if (value === undefined || value === null || typeof value !== 'object') {
              fail('composable 的 reactive 初始值必须是静态对象或数组')
            }
            declaration.init = t.callExpression(t.identifier('reactive'), [t.valueToNode(value)])
          } else if (kind === 'computed' && t.isCallExpression(init)) {
            const getterArg = init.arguments[0]
            if (!getterArg || !t.isArrowFunctionExpression(getterArg) || getterArg.params.length !== 0) {
              return fail('computed getter 必须是无参箭头函数')
            }
            declaration.init = t.callExpression(t.identifier('computed'), [getterArg])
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

function composableError(filename: string, node: t.Node, reason: string): Error {
  return new Error(`${filename}:${node.loc?.start.line ?? '?'}: 无法静态编译 composable：${reason}`)
}
