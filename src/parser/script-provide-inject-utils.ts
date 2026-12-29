import type { Binding, NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { generateCode, isAppComponent, isPageComponent, projectRelativePath, traverseAST } from '@/utils/index.js'
import type { NativeProvideMember, SetupStaticValue } from '@/types/compiler.js'
import { getSetupFunctionPath, getVueCallName, isSetupDeclaration, loweredComposableApis } from './script-binding-utils.js'
import { loweredReadonlySources, type CompositionApiWarning } from './script-composition-api-utils.js'
import { readInjectionLiteral, resolveInjectionKey } from './script-injection-key.js'
import { NativeFunctionCodegenError, printNativeFunction } from './native-function-codegen.js'
import { readStaticScriptValue, unwrapSetupLiteral } from './script-static-value.js'
import { injectedAssignmentTarget, injectedCallWriteTargets, isGuardedInjectWrite } from './script-injected-write-utils.js'

export interface NativeProvideSpec {
  key: string
  packetKey: string
  valueKind: 'reactive' | 'static' | 'function' | 'object'
  expression: string
  readonlyRef?: 'r' | 's'
  readonlyReactive?: true
  propInput?: 'value' | 'ref'
  nonRef?: true
  diagnosticOnly?: true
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
  writes?: Array<{ line: number; depth: number }>
  valueWrites?: number[]
}

export const NATIVE_INJECT_ATTRIBUTE = 'fmp-inject'
export const NATIVE_INJECT_PROPERTY = 'fmpInject'

function nativeInjectRead(spec: NativeInjectSpec, forData = false, valueAccess = false, writeSite?: string): t.CallExpression {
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
    ...(valueAccess || writeSite ? [t.booleanLiteral(valueAccess)] : []),
    ...(writeSite ? [t.booleanLiteral(true), t.stringLiteral(writeSite)] : [])
  ])
}

export function buildNativeInjectRead(spec: NativeInjectSpec): string {
  return generateCode(nativeInjectRead(spec, true)).code
}

const inlineReactiveApis = new Set(['ref', 'shallowRef', 'reactive', 'shallowReactive', 'computed', 'customRef'])

export function hoistInlineProvides(ast: t.File, filename: string, isPage: boolean, propInputs: Map<string, 'value' | 'ref'>): Map<string, number> {
  const bindings = new Map<string, number>()
  traverseAST(ast, {
    CallExpression(path) {
      const call = path.node
      if (getVueCallName(call, path.scope) !== 'provide') return
      const stmt = path.parentPath
      const value = unwrapSetupLiteral(call.arguments[1])
      const line = call.loc?.start.line ?? 1
      const scope = path.scope
      const binding = t.isIdentifier(value) ? scope.getBinding(value.name) : undefined
      const source = binding?.constant && binding.path.isVariableDeclarator() && t.isIdentifier(binding.path.node.id)
        ? unwrapSetupLiteral(binding.path.node.init) : value
      const propGetter = readPropProvide(source, scope)
      const dynamicProp = t.isMemberExpression(source) && isPropsObject(source.object, scope) && !propGetter
      if (!stmt.isExpressionStatement() || !stmt.parentPath.isProgram()) {
        if (propGetter || dynamicProp) throw unsupportedInlineProvide(filename, line, 'props 提供值须在 setup 顶层注册')
        return
      }
      if (propGetter && (isPage || isAppComponent(filename))) {
        throw unsupportedInlineProvide(filename, line, '页面和 app.vue 没有原生组件 props；请在组件中提供，或从 onLoad 路由参数初始化 ref 后提供该 ref')
      }
      if (dynamicProp) throw unsupportedInlineProvide(filename, line, 'props 提供值必须使用静态属性名')
      if (t.isIdentifier(value)) {
        if (propGetter) {
          if (propGetter.kind === 'value') {
            call.arguments[1] = hoistProp(propGetter)
            return
          }
          propInputs.set(value.name, 'ref')
        }
        call.arguments[1] = value
        return
      }
      if (!t.isExpression(value) || call.arguments.length !== 2) {
        throw unsupportedInlineProvide(filename, line)
      }
      function hoist(initializer: t.CallExpression, api: string): t.Identifier {
        const args = initializer.arguments
        if (args.length > (api === 'toRef' ? 3 : 1) || (args.length === 0 && api !== 'ref' && api !== 'shallowRef') ||
            (args.length > 0 && !t.isExpression(args[0]))) throw unsupportedInlineProvide(filename, line)
        const id = scope.generateUidIdentifier('fmpProvide')
        stmt.insertBefore(t.inherits(t.variableDeclaration('const', [
          t.inherits(t.variableDeclarator(id, initializer), call)
        ]), call))
        bindings.set(id.name, line)
        return id
      }
      function hoistProp(input: { kind: 'value' | 'ref'; expression: t.Expression }): t.Identifier {
        const expression = input.expression
        const existing = t.isCallExpression(expression) && getVueCallName(expression, scope) === 'computed'
        const computed = existing ? expression : t.callExpression(t.identifier('computed'), [t.arrowFunctionExpression([], expression)])
        if (!existing) loweredComposableApis.set(computed, 'computed')
        const id = hoist(computed, 'computed')
        propInputs.set(id.name, input.kind)
        return id
      }
      if (propGetter) {
        call.arguments[1] = hoistProp(propGetter)
        return
      }
      if (t.isObjectExpression(value)) {
        for (const property of value.properties) {
          if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) continue
          const member = unwrapSetupLiteral(property.value)
          if (!member || !t.isExpression(member)) continue
          const memberBinding = t.isIdentifier(member) ? scope.getBinding(member.name) : undefined
          const memberSource = memberBinding?.constant && memberBinding.path.isVariableDeclarator() && t.isIdentifier(memberBinding.path.node.id)
            ? unwrapSetupLiteral(memberBinding.path.node.init) : member
          const memberProp = readPropProvide(memberSource, scope)
          const memberDynamicProp = t.isMemberExpression(memberSource) && isPropsObject(memberSource.object, scope) && !memberProp
          if (memberProp && (isPage || isAppComponent(filename))) {
            throw unsupportedInlineProvide(filename, line, '页面和 app.vue 没有原生组件 props；请在组件中提供，或从 onLoad 路由参数初始化 ref 后提供该 ref')
          }
          if (memberDynamicProp) throw unsupportedInlineProvide(filename, line, 'props 提供值必须使用静态属性名')
          if (t.isIdentifier(member)) {
            property.value = memberProp?.kind === 'value' ? hoistProp(memberProp) : member
            continue
          }
          if (memberProp) {
            property.value = hoistProp(memberProp)
            continue
          }
          if (t.isCallExpression(member)) {
            const api = getVueCallName(member, scope)
            if (api && (inlineReactiveApis.has(api) || (api === 'toRef' && (isReactivePropertyRef(member, scope) || member.arguments.length === 1)))) {
              property.value = hoist(member, api)
              continue
            }
          }
        }
        call.arguments[1] = value
        return
      }
      if (t.isCallExpression(value)) {
        const api = getVueCallName(value, scope)
        if (api && (inlineReactiveApis.has(api) || api === 'toRef' && isReactivePropertyRef(value, scope))) {
          call.arguments[1] = hoist(value, api)
        } else if (api === 'readonly' || api === 'shallowReadonly') {
          const source = unwrapSetupLiteral(value.arguments[0])
          if (value.arguments.length !== 1 || !t.isExpression(source)) throw unsupportedInlineProvide(filename, line)
          const sourceApi = t.isCallExpression(source) ? getVueCallName(source, scope) : null
          if (t.isCallExpression(source) && sourceApi && inlineReactiveApis.has(sourceApi)) {
            value.arguments[0] = hoist(source, sourceApi)
          } else if (isStaticReadonlyContainer(source, scope)) {
            const reactive = t.callExpression(t.identifier('reactive'), [source])
            loweredComposableApis.set(reactive, 'reactive')
            value.arguments[0] = hoist(reactive, 'reactive')
          } else if (!t.isIdentifier(source)) throw unsupportedInlineProvide(filename, line)
          call.arguments[1] = value
        } else throw unsupportedInlineProvide(filename, line)
      } else call.arguments[1] = value
    },
    Program: {
      exit(path) { if (bindings.size) path.scope.crawl() }
    }
  })
  return bindings
}

function isPropsObject(node: t.Node | undefined | null, scope: Scope): boolean {
  if (!t.isIdentifier(node)) return false
  const binding = scope.getBinding(node.name)
  const init = binding?.constant && binding.path.isVariableDeclarator() ? unwrapSetupLiteral(binding.path.node.init) : undefined
  return t.isCallExpression(init) && ['defineProps', 'withDefaults'].includes(getVueCallName(init, scope) ?? '')
}

function readPropProvide(node: t.Node | undefined | null, scope: Scope): { kind: 'value' | 'ref'; expression: t.Expression } | undefined {
  const isProp = (candidate: t.Node | undefined | null): candidate is t.MemberExpression => t.isMemberExpression(candidate) &&
    isPropsObject(candidate.object, scope) && (candidate.computed ? t.isStringLiteral(candidate.property) : t.isIdentifier(candidate.property))
  if (isProp(node)) return { kind: 'value', expression: node }
  if (!t.isCallExpression(node)) return
  const api = getVueCallName(node, scope)
  const [source, key] = node.arguments
  if (api === 'toRef' && (node.arguments.length === 2 || node.arguments.length === 3) &&
    t.isIdentifier(source) && isPropsObject(source, scope) && t.isStringLiteral(key)) {
    const fallback = node.arguments[2]
    if (fallback !== undefined && !t.isExpression(fallback)) return undefined
    const member = t.memberExpression(t.cloneNode(source), t.cloneNode(key), true)
    return {
      kind: 'ref',
      expression: fallback ? t.logicalExpression('??', member, t.cloneNode(fallback)) : member
    }
  }
  if (api === 'computed' && node.arguments.length === 1 &&
    (t.isArrowFunctionExpression(source) || t.isFunctionExpression(source)) && !source.async && !source.generator &&
    !source.params.length && usesProps(source, scope)) {
    return { kind: 'ref', expression: node }
  }
  return undefined
}

function usesProps(node: t.Node | undefined | null, scope: Scope): boolean {
  let found = false
  if (node) t.traverseFast(node, child => { if (isPropsObject(child, scope)) found = true })
  return found
}

function isStaticReadonlyContainer(source: t.Expression, scope: Scope): boolean {
  const binding = t.isIdentifier(source) ? scope.getBinding(source.name) : undefined
  const value = binding?.constant && binding.kind === 'const' && binding.path.isVariableDeclarator()
    ? unwrapSetupLiteral(binding.path.node.init) : source
  return (t.isObjectExpression(value) || t.isArrayExpression(value)) && readStaticScriptValue(value) !== undefined
}

function isReactivePropertyRef(call: t.CallExpression, scope: Scope): boolean {
  const source = call.arguments[0]
  const binding = t.isIdentifier(source) ? scope.getBinding(source.name) : undefined
  const declaration = binding?.path
  const initializer = declaration?.isVariableDeclarator() ? declaration.node.init : undefined
  return call.arguments.length === 2 && typeof readStaticScriptValue(call.arguments[1]) === 'string' &&
    t.isCallExpression(initializer) && ['reactive', 'shallowReactive'].includes(getVueCallName(initializer, scope) ?? '')
}

export function unsupportedInlineProvide(filename: string, line: number | undefined, detail?: string): NativeFunctionCodegenError {
  return new NativeFunctionCodegenError(line,
    `无法生成内联 provide${detail ? `：${detail}` : ' 的原生注入'}；请使用静态键，并尝试先将受支持的响应式值、静态值或 setup 函数声明为具名变量，再传给 provide`, filename)
}

export function extractNativeProvideInject(
  ast: t.File,
  filename: string,
  inputRoot: string,
  warnings: CompositionApiWarning[],
  isPage = isPageComponent(filename),
  inlineBindings: ReadonlyMap<string, number> = new Map(),
  propInputs: ReadonlyMap<string, 'value' | 'ref'> = new Map()
): { nativeProvides: NativeProvideSpec[]; nativeInjects: NativeInjectSpec[] } {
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
          const propInput = t.isIdentifier(value) ? propInputs.get(value.name) : undefined
          const inline = !t.isIdentifier(value) || inlineBindings.has(value.name) || propInput !== undefined
          const failInline = () => unsupportedInlineProvide(filename, callPath.node.loc?.start.line)
          if (!key) {
            if (inline) throw failInline()
            continue
          }
          const binding = t.isIdentifier(value) ? program.scope.getBinding(value.name) : undefined
          const readonlySource = readReadonlySource(value) ??
            (binding?.constant && binding.path.isVariableDeclarator() ? loweredReadonlySources.get(binding.path.node) : undefined)
          const initializer = binding?.kind === 'const' && binding.constant && binding.path.isVariableDeclarator()
            ? unwrapSetupLiteral(binding.path.node.init) : undefined
          const staticValue = readInjectionLiteral(t.isObjectExpression(initializer) || t.isArrayExpression(initializer) ? initializer : value)
          if (staticValue !== undefined) {
            nativeProvides.push({ ...key, valueKind: 'static', expression: '', staticValue })
          } else if (readonlySource && t.isIdentifier(readonlySource.value) && refNames.has(readonlySource.value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: readonlySource.value.name, readonlyRef: readonlySource.mark })
          } else if (readonlySource && t.isIdentifier(readonlySource.value) && reactiveNames.has(readonlySource.value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: readonlySource.value.name,
              readonlyRef: readonlySource.mark, readonlyReactive: true })
          } else if (readonlySource) {
            if (inline) throw failInline()
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: '', readonlyRef: readonlySource.mark, diagnosticOnly: true })
            warnings.push({
              api: 'provide',
              line: callPath.node.loc?.start.line,
              message: '无法静态解析只读提供值，已省略；请用 readonly 包装具名 reactive 或 ref，或用 computed(() => state.field) 提供所需字段'
            })
          } else if (t.isIdentifier(value) && propInput && refNames.has(value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: value.name, readonlyRef: 'r', propInput,
              ...(propInput === 'value' && { nonRef: true }) })
          } else if (t.isIdentifier(value) && reactiveNames.has(value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: value.name,
              ...(!refNames.has(value.name) && { nonRef: true }) })
          } else if (t.isIdentifier(value) && modelNames.has(value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: modelNames.get(value.name)! })
          } else if (t.isObjectExpression(value)) {
            const members = readProvideMembers(value, program, { reactiveNames, refNames, modelNames, propInputs })
            if (!members) throw failInline()
            nativeProvides.push({ ...key, valueKind: 'object', expression: '', members })
          } else if (t.isArrowFunctionExpression(value) || t.isFunctionExpression(value)) {
            const id = program.scope.generateUidIdentifier('fmpProvideFunction')
            program.pushContainer('body', t.variableDeclaration('const', [t.variableDeclarator(id, value)]))
            nativeProvides.push({ ...key, valueKind: 'function', expression: id.name })
          } else if (t.isIdentifier(value) && getSetupFunctionPath(value.name, program.scope)) {
            nativeProvides.push({ ...key, valueKind: 'function', expression: value.name })
          } else if (inline) {
            throw failInline()
          } else if (binding?.path.isVariableDeclarator()) {
            warnings.push({ api: 'provide', line: callPath.node.loc?.start.line,
              message: '无法静态解析提供值的变量或成员，已省略；请使用静态 const 字面量、具名 reactive 或 ref' })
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
        program.scope.crawl()
        for (const spec of nativeInjects) {
          const binding = program.scope.getBinding(spec.variable)
          if (binding) injectBindings.set(binding, spec)
        }
        program.traverse({
          CallExpression(path) {
            if (path.node.loc) for (const { node, scope, depth } of injectedCallWriteTargets(path)) {
              recordInjectedMemberWrite(node, scope, injectBindings, path, depth)
            }
          },
          'AssignmentExpression|UpdateExpression|UnaryExpression'(path) {
            const target = injectedAssignmentTarget(path)
            recordInjectedMemberWrite(target, path.scope, injectBindings, path)
            const targets = injectedWriteTargets(target, path.scope, injectBindings)
            if (!targets.size) return
            if ((path.isAssignmentExpression() || path.isUpdateExpression()) &&
              t.isMemberExpression(target) && isRefValue(target) && t.isIdentifier(target.object)) {
              const binding = path.scope.getBinding(target.object.name)
              const spec = binding && injectBindings.get(binding)
              if (spec && binding) {
                const line = path.node.loc?.start.line
                if (line !== undefined && !isGuardedInjectWrite(path, binding)) (spec.valueWrites ??= []).push(line)
                const sourcePath = projectRelativePath(inputRoot, filename).replace(/\\/g, '/')
                target.object = nativeInjectRead(spec, false, false, `${sourcePath}: 注入键 ${JSON.stringify(spec.key)}`)
                return
              }
            }
            for (const variable of targets) {
              warnings.push({ api: 'inject', message: `注入值 "${variable}" 为只读，已省略写入操作`, line: path.node.loc?.start.line })
            }
            const statement = path.parentPath
            path.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
            path.skip()
            if (statement?.isExpressionStatement()) statement.remove()
          }
        })
        program.traverse({
          ReferencedIdentifier(refPath) {
            const binding = refPath.scope.getBinding(refPath.node.name)
            const spec = binding && injectBindings.get(binding)
            if (!spec || refPath.findParent(ancestor => ancestor.isTSType())) return
            const parent = refPath.parentPath
            if ((parent?.isMemberExpression() || parent?.isOptionalMemberExpression()) &&
              parent.node.object === refPath.node && isRefValue(parent.node)) {
              parent.replaceWith(nativeInjectRead(spec, false, true))
            } else {
              refPath.replaceWith(nativeInjectRead(spec))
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

function recordInjectedMemberWrite(
  node: t.Node | undefined,
  scope: Scope,
  injections: ReadonlyMap<Binding, NativeInjectSpec>,
  path: NodePath,
  depth = 0,
  seen = new Set<Binding>()
): void {
  node = unwrapSetupLiteral(node) ?? undefined
  if (t.isMemberExpression(node)) {
    recordInjectedMemberWrite(node.object, scope, injections, path, depth + 1, seen)
  } else if (t.isIdentifier(node) && depth > 0) {
    const binding = scope.getBinding(node.name)
    if (!binding || seen.has(binding)) return
    seen.add(binding)
    const spec = injections.get(binding)
    if (spec) {
      const line = path.node.loc?.start.line
      if (line !== undefined && !isGuardedInjectWrite(path, binding)) (spec.writes ??= []).push({ line, depth })
    }
    else if (binding.kind === 'const' && binding.constant && binding.path.isVariableDeclarator()) {
      recordInjectedMemberWrite(binding.path.node.init ?? undefined, binding.path.scope, injections, path, depth, seen)
    }
  } else if (t.isObjectPattern(node) || t.isArrayPattern(node)) {
    const entries = t.isObjectPattern(node) ? node.properties : node.elements
    for (const entry of entries) {
      recordInjectedMemberWrite(t.isObjectProperty(entry) ? entry.value : entry ?? undefined, scope, injections, path)
    }
  } else if (t.isRestElement(node) || t.isAssignmentPattern(node)) {
    recordInjectedMemberWrite(t.isRestElement(node) ? node.argument : node.left, scope, injections, path)
  }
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
  targets = new Set<string>()
): Set<string> {
  if (t.isIdentifier(node)) {
    const binding = scope.getBinding(node.name)
    if (binding && injections.has(binding)) targets.add(node.name)
  } else if (t.isMemberExpression(node) && t.isIdentifier(node.object) && isRefValue(node)) {
    injectedWriteTargets(node.object, scope, injections, targets)
  } else if (t.isAssignmentPattern(node)) {
    injectedWriteTargets(node.left, scope, injections, targets)
  } else if (t.isRestElement(node)) {
    injectedWriteTargets(node.argument, scope, injections, targets)
  } else if (t.isObjectPattern(node)) {
    for (const property of node.properties) {
      injectedWriteTargets(t.isObjectProperty(property) ? property.value : property, scope, injections, targets)
    }
  } else if (t.isArrayPattern(node)) {
    for (const element of node.elements) {
      if (element) injectedWriteTargets(element, scope, injections, targets)
    }
  } else if (t.isTSAsExpression(node) || t.isTSNonNullExpression(node) || t.isTSTypeAssertion(node)) {
    injectedWriteTargets(node.expression, scope, injections, targets)
  }
  return targets
}

/**
 * 把 `provide(key, { value, disabled, toggle })` 这类对象字面量拆成可在原生组件上按需读取的成员。
 * 只接受能静态确定来源的成员；其余情况返回 null，交给降级诊断。
 */
function readProvideMembers(
  value: t.ObjectExpression,
  program: NodePath<t.Program>,
  names: { reactiveNames: Set<string>; refNames: Set<string>; modelNames: Map<string, string>; propInputs: ReadonlyMap<string, 'value' | 'ref'> }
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
    } else if (t.isIdentifier(member) && names.propInputs.get(member.name) === 'value' && names.refNames.has(member.name)) {
      members.push({ name, kind: 'data', expression: member.name })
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
