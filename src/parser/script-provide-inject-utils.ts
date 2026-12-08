import type { Binding, NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { generateCode, isPageComponent, traverseAST } from '@/utils/index.js'
import type { NativeProvideMember, SetupStaticValue } from '@/types/compiler.js'
import { getSetupFunctionPath, getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import type { CompositionApiWarning } from './script-composition-api-utils.js'
import { resolveInjectionKey } from './script-injection-key.js'
import { NativeFunctionCodegenError, printNativeFunction } from './native-function-codegen.js'
import { readStaticScriptValue } from './script-static-value.js'

export interface NativeProvideSpec {
  key: string
  packetKey: string
  valueKind: 'reactive' | 'static' | 'function' | 'object'
  expression: string
  readonlyRef?: 'r' | 's'
  staticValue?: unknown
  members?: NativeProvideMember[]
}

export interface NativeInjectSpec {
  key: string
  variable: string
  packetKey: string
  isPage: boolean
  fallbackOnly?: true
  defaultValue?: SetupStaticValue
  defaultGetter?: string
}

export const NATIVE_INJECT_ATTRIBUTE = 'fmp-inject'
export const NATIVE_INJECT_PROPERTY = 'fmpInject'

function nativeInjectRead(spec: NativeInjectSpec, forData = false, valueAccess = false, writing = false): t.CallExpression {
  return t.callExpression(t.memberExpression(t.identifier('__fmpComposition'), t.identifier('readInject')), [
    t.thisExpression(),
    spec.isPage || spec.fallbackOnly ? t.nullLiteral() : t.memberExpression(
      t.memberExpression(t.thisExpression(), t.identifier('properties')),
      t.identifier(NATIVE_INJECT_PROPERTY)
    ),
    t.stringLiteral(spec.packetKey),
    t.stringLiteral(spec.variable),
    spec.defaultValue === undefined ? t.unaryExpression('void', t.numericLiteral(0)) : t.valueToNode(spec.defaultValue),
    t.booleanLiteral(forData),
    ...(valueAccess || writing ? [t.booleanLiteral(valueAccess)] : []),
    ...(writing ? [t.booleanLiteral(true)] : [])
  ])
}

export function buildNativeInjectRead(spec: NativeInjectSpec): string {
  return generateCode(nativeInjectRead(spec, true)).code
}

export function extractNativeProvideInject(
  ast: t.File,
  filename: string,
  inputRoot: string,
  warnings: CompositionApiWarning[]
): { nativeProvides: NativeProvideSpec[]; nativeInjects: NativeInjectSpec[] } {
  const isPage = isPageComponent(filename)
  const reactiveNames = new Set<string>()
  const refNames = new Set<string>()
  const modelNames = new Map<string, string>()
  const nativeProvides: NativeProvideSpec[] = []
  const nativeInjects: NativeInjectSpec[] = []
  const injectBindings = new Map<Binding, NativeInjectSpec>()

  traverseAST(ast, {
    VariableDeclarator(path) {
      if (!isSetupDeclaration(path.parentPath)) return
      const { id, init } = path.node
      if (!t.isIdentifier(id) || !t.isCallExpression(init)) return
      const api = getVueCallName(init, path.scope)
      if (api === 'ref' || api === 'reactive' || api === 'computed' || api === 'customRef' || api === 'shallowRef') reactiveNames.add(id.name)
      if (api === 'ref' || api === 'computed' || api === 'shallowRef' || api === 'customRef') refNames.add(id.name)
      if (api === 'defineModel') {
        const [name] = init.arguments
        modelNames.set(id.name, t.isStringLiteral(name) ? name.value : 'modelValue')
      }
    }
  })

  traverseAST(ast, {
    Program(program) {
      const toRemove: NodePath[] = []
      for (const stmt of program.get('body')) {
        if (stmt.isExpressionStatement()) {
          const callPath = stmt.get('expression')
          if (!callPath.isCallExpression() || getVueCallName(callPath.node, callPath.scope) !== 'provide') continue
          const [keyNode, value] = callPath.node.arguments
          const key = resolveInjectionKey(keyNode, program.scope, filename, inputRoot)
          if (!key) continue
          const readonlySource = readReadonlySource(value)
          const staticValue = readStaticScriptValue(value)
          if (staticValue !== undefined) {
            nativeProvides.push({ ...key, valueKind: 'static', expression: '', staticValue })
          } else if (t.isIdentifier(value) && reactiveNames.has(value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: value.name })
          } else if (readonlySource && t.isIdentifier(readonlySource.value) && refNames.has(readonlySource.value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: readonlySource.value.name, readonlyRef: readonlySource.mark })
          } else if (readonlySource && t.isIdentifier(readonlySource.value) && reactiveNames.has(readonlySource.value.name)) {
            warnings.push({
              api: 'provide',
              line: callPath.node.loc?.start.line,
              message: '原生注入数据包无法保留 readonly(reactive(...)) 的只读代理，已省略；请用 computed(() => state.field) 提供所需字段'
            })
          } else if (t.isIdentifier(value) && modelNames.has(value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: modelNames.get(value.name)! })
          } else if (t.isObjectExpression(value)) {
            const members = readProvideMembers(value, program, { reactiveNames, refNames, modelNames })
            if (!members) continue
            nativeProvides.push({ ...key, valueKind: 'object', expression: '', members })
          } else if (t.isArrowFunctionExpression(value) || t.isFunctionExpression(value)) {
            const id = program.scope.generateUidIdentifier('fmpProvideFunction')
            program.pushContainer('body', t.variableDeclaration('const', [t.variableDeclarator(id, value)]))
            nativeProvides.push({ ...key, valueKind: 'function', expression: id.name })
          } else if (t.isIdentifier(value) && getSetupFunctionPath(value.name, program.scope)) {
            nativeProvides.push({ ...key, valueKind: 'function', expression: value.name })
          } else if (t.isCallExpression(value) && /^(?:ref|shallowRef|computed|customRef|reactive)$/.test(getVueCallName(value, program.scope) ?? '')) {
            warnings.push({ api: 'provide', line: callPath.node.loc?.start.line,
              message: '原生注入需要具名响应式绑定；请先声明变量，再将该变量传给 provide' })
          } else {
            continue
          }
          toRemove.push(stmt)
        } else if (stmt.isVariableDeclaration()) {
          for (const decl of stmt.get('declarations')) {
            const { id, init } = decl.node
            if (!t.isIdentifier(id) || !t.isCallExpression(init) || getVueCallName(init, program.scope) !== 'inject') continue
            const key = resolveInjectionKey(init.arguments[0], program.scope, filename, inputRoot)
            const spec: NativeInjectSpec = { ...(key ?? { key: '', packetKey: '', fallbackOnly: true }), variable: id.name, isPage }
            const parsed = parseInjectCall(spec, init, program, filename)
            if (!key || !parsed) {
              warnings.push({
                api: 'inject',
                line: init.loc?.start.line,
                message: parsed ? '动态注入键无法映射，使用默认值；请改用静态字符串或可静态解析的 Symbol 键' :
                  '默认值无法在原生实例中执行，使用 undefined；请改用静态值、受支持的 ref 默认值或本地函数工厂'
              })
            }
            nativeInjects.push(parsed ?? spec)
            toRemove.push(decl)
          }
        }
      }

      if (nativeInjects.length) {
        const defaultWriteTargets = new WeakSet<t.Node>()
        program.scope.crawl()
        for (const spec of nativeInjects) {
          const binding = program.scope.getBinding(spec.variable)
          if (binding) injectBindings.set(binding, spec)
        }
        program.traverse({
          'AssignmentExpression|UpdateExpression|UnaryExpression|ForInStatement|ForOfStatement'(path) {
            const target = path.isAssignmentExpression() ? path.node.left :
              path.isUpdateExpression() || path.isUnaryExpression({ operator: 'delete' }) ? path.node.argument :
                path.isForInStatement() || path.isForOfStatement() ? path.node.left : undefined
            const memberTargets = injectedWriteTargets(target, path.scope, injectBindings, true)
            for (const id of memberTargets) {
              const binding = path.scope.getBinding(id.name)
              const spec = binding && injectBindings.get(binding)
              const message = `不能直接修改注入对象 "${id.name}"；请由提供方通过 provide 暴露更新函数，再在注入方调用`
              if (!spec?.defaultGetter) throw new NativeFunctionCodegenError(path.node.loc?.start.line, message, filename)
              defaultWriteTargets.add(id)
              if (!spec.fallbackOnly) warnings.push({
                api: 'inject', line: path.node.loc?.start.line, message: `${message}；此操作仅在实际使用本地默认值时生效`
              })
            }
            const targets = injectedWriteTargets(target, path.scope, injectBindings)
            if (!targets.size) return
            if (path.isForInStatement() || path.isForOfStatement()) {
              throw new NativeFunctionCodegenError(path.node.loc?.start.line,
                '不能将只读注入值作为循环赋值目标；请改用局部变量', filename)
            }
            if ((path.isAssignmentExpression() || path.isUpdateExpression()) &&
              t.isMemberExpression(target) && isRefValue(target) && t.isIdentifier(target.object)) {
              const binding = path.scope.getBinding(target.object.name)
              const spec = binding && injectBindings.get(binding)
              if (spec) {
                warnings.push({ api: 'inject', message: `注入值 "${spec.variable}" 为只读，原生实例将拒绝写入`, line: path.node.loc?.start.line })
                target.object = t.callExpression(t.memberExpression(t.identifier('__fmpComposition'), t.identifier('protectInjectWrite')), [
                  nativeInjectRead(spec)
                ])
                return
              }
            }
            for (const variable of targets) {
              warnings.push({ api: 'inject', message: `注入值 "${variable.name}" 为只读，已省略写入操作`, line: path.node.loc?.start.line })
            }
            const statement = path.parentPath
            path.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
            path.skip()
            if (statement?.isExpressionStatement()) statement.remove()
          },
          ReferencedIdentifier(refPath) {
            const binding = refPath.scope.getBinding(refPath.node.name)
            const spec = binding && injectBindings.get(binding)
            if (!spec || refPath.findParent(ancestor => ancestor.isTSType())) return
            const parent = refPath.parentPath
            const writing = defaultWriteTargets.has(refPath.node)
            if ((parent?.isMemberExpression() || parent?.isOptionalMemberExpression()) &&
              parent.node.object === refPath.node && isRefValue(parent.node)) {
              parent.replaceWith(nativeInjectRead(spec, false, true, writing))
            } else {
              refPath.replaceWith(nativeInjectRead(spec, false, false, writing))
            }
          }
        })
      }

      for (const stmt of toRemove) stmt.remove()
      if (toRemove.length) program.scope.crawl()
      program.skip()
    }
  })

  return { nativeProvides, nativeInjects }
}

function readReadonlySource(node: t.Node | undefined): { value: t.Node | undefined; mark: 'r' | 's' } | undefined {
  if (!t.isCallExpression(node) || !t.isMemberExpression(node.callee) || node.callee.loc ||
    !t.isIdentifier(node.callee.object, { name: '__fmpComposition' }) ||
    !t.isIdentifier(node.callee.property, { name: 'readonly' })) return
  return { value: node.arguments[0], mark: t.isBooleanLiteral(node.arguments[1], { value: true }) ? 's' : 'r' }
}

function isRefValue(node: t.MemberExpression | t.OptionalMemberExpression): boolean {
  return node.computed ? t.isStringLiteral(node.property, { value: 'value' }) :
    t.isIdentifier(node.property, { name: 'value' })
}

function injectedWriteTargets(
  node: t.Node | undefined,
  scope: Scope,
  injections: ReadonlyMap<Binding, NativeInjectSpec>,
  memberOnly = false,
  targets = new Set<t.Identifier>()
): Set<t.Identifier> {
  if (t.isIdentifier(node)) {
    const binding = scope.getBinding(node.name)
    if (!memberOnly && binding && injections.has(binding)) targets.add(node)
  } else if (t.isMemberExpression(node)) {
    const directValue = t.isIdentifier(node.object) && isRefValue(node)
    if (directValue !== memberOnly) collectMemberRoot(node.object)
  } else if (t.isAssignmentPattern(node)) {
    visit(node.left)
  } else if (t.isRestElement(node)) {
    visit(node.argument)
  } else if (t.isObjectPattern(node)) {
    for (const property of node.properties) {
      visit(t.isObjectProperty(property) ? property.value : property)
    }
  } else if (t.isArrayPattern(node)) {
    for (const element of node.elements) {
      if (element) visit(element)
    }
  } else if (t.isTSAsExpression(node) || t.isTSNonNullExpression(node) || t.isTSTypeAssertion(node)) {
    visit(node.expression)
  }
  return targets

  function visit(child: t.Node) {
    injectedWriteTargets(child, scope, injections, memberOnly, targets)
  }

  function collectMemberRoot(root: t.Node) {
    if (t.isMemberExpression(root)) collectMemberRoot(root.object)
    else if (t.isTSAsExpression(root) || t.isTSNonNullExpression(root) || t.isTSTypeAssertion(root)) collectMemberRoot(root.expression)
    else injectedWriteTargets(root, scope, injections, false, targets)
  }
}

/**
 * 把 `provide(key, { value, disabled, toggle })` 这类对象字面量拆成可在原生组件上按需读取的成员。
 * 只接受能静态确定来源的成员；其余情况返回 null，交给降级诊断。
 */
function readProvideMembers(
  value: t.ObjectExpression,
  program: NodePath<t.Program>,
  names: { reactiveNames: Set<string>; refNames: Set<string>; modelNames: Map<string, string> }
): NativeProvideMember[] | null {
  const members: NativeProvideMember[] = []
  for (const property of value.properties) {
    if (!t.isObjectProperty(property) && !t.isObjectMethod(property)) return null
    if (property.computed) return null
    const name = t.isIdentifier(property.key) ? property.key.name : t.isStringLiteral(property.key) ? property.key.value : undefined
    if (name === undefined) return null
    if (t.isObjectMethod(property)) {
      if (property.kind !== 'method') return null
      const fn = t.functionExpression(null, property.params, property.body, property.generator, property.async)
      members.push({ name, kind: 'function', expression: hoistProvideFunction(fn, program) })
      continue
    }
    const member = property.value
    if (!t.isExpression(member)) return null
    const staticValue = readStaticScriptValue(member)
    if (staticValue !== undefined) {
      members.push({ name, kind: 'static', expression: '', staticValue })
    } else if (t.isIdentifier(member) && names.modelNames.has(member.name)) {
      members.push({ name, kind: 'ref', expression: names.modelNames.get(member.name)! })
    } else if (t.isIdentifier(member) && names.refNames.has(member.name)) {
      members.push({ name, kind: 'ref', expression: member.name })
    } else if (t.isIdentifier(member) && names.reactiveNames.has(member.name)) {
      members.push({ name, kind: 'data', expression: member.name })
    } else if (t.isArrowFunctionExpression(member) || t.isFunctionExpression(member)) {
      members.push({ name, kind: 'function', expression: hoistProvideFunction(member, program) })
    } else if (t.isIdentifier(member) && getSetupFunctionPath(member.name, program.scope)) {
      members.push({ name, kind: 'function', expression: member.name })
    } else {
      return null
    }
  }
  return members
}

function hoistProvideFunction(fn: t.ArrowFunctionExpression | t.FunctionExpression, program: NodePath<t.Program>): string {
  const id = program.scope.generateUidIdentifier('fmpProvideFunction')
  program.pushContainer('body', t.variableDeclaration('const', [t.variableDeclarator(id, fn)]))
  return id.name
}

function parseInjectCall(
  spec: NativeInjectSpec,
  node: t.CallExpression,
  program: NodePath<t.Program>,
  filename: string
): NativeInjectSpec | null {
  const { scope } = program
  const [, value, factory] = node.arguments
  if (node.arguments.length > 3 || (factory && !t.isBooleanLiteral(factory))) return null
  if (!value || (t.isIdentifier(value, { name: 'undefined' }) && !scope.getBinding('undefined'))) return spec
  const binding = t.isIdentifier(value) ? scope.getBinding(value.name) : undefined
  const staticValue = readStaticScriptValue(binding?.kind === 'const' && binding.constant &&
    binding.path.isVariableDeclarator() ? binding.path.node.init : value)
  if (staticValue !== undefined) return { ...spec, defaultValue: staticValue }
  if (t.isCallExpression(value) && value.arguments.length <= 1 &&
    ['ref', 'shallowRef'].includes(getVueCallName(value, scope) ?? '')) {
    const [argument = t.unaryExpression('void', t.numericLiteral(0))] = value.arguments
    if (!t.isExpression(argument)) return null
    const initial = readStaticScriptValue(argument)
    let expression: string
    if (initial !== undefined) expression = JSON.stringify(initial)
    else {
      const getter = scope.generateUidIdentifier('fmpInjectDefault')
      program.pushContainer('body', t.functionDeclaration(getter, [], t.blockStatement([t.returnStatement(t.cloneNode(argument))])))
      expression = `this[${JSON.stringify(getter.name)}]()`
    }
    return { ...spec, defaultGetter: `{ _isRef: true, value: ${expression} }` }
  }
  const asFactory = t.isBooleanLiteral(factory, { value: true })
  if (t.isArrowFunctionExpression(value) || t.isFunctionExpression(value)) {
    if (!asFactory) return { ...spec, defaultGetter: printNativeFunction(value, filename) }
    const method = scope.generateUidIdentifier('fmpInjectFactory')
    program.pushContainer('body', t.variableDeclaration('const', [t.variableDeclarator(method, value)]))
    return { ...spec, defaultGetter: `this[${JSON.stringify(method.name)}]()` }
  }
  if (t.isIdentifier(value) && getSetupFunctionPath(value.name, scope)) {
    const method = `this[${JSON.stringify(value.name)}]`
    return { ...spec, defaultGetter: asFactory ? `${method}()` : `${method}.bind(this)` }
  }
  return null
}
