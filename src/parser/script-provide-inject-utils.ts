import type { Binding, NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import { generateCode, isPageComponent, traverseAST } from '@/utils/index.js'
import type { SetupStaticValue } from '@/types/compiler.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import { resolveInjectionKey } from './script-injection-key.js'
import { printNativeFunction } from './native-function-codegen.js'
import { readStaticScriptValue } from './script-static-value.js'

export interface NativeProvideSpec {
  key: string
  packetKey: string
  valueKind: 'reactive' | 'static' | 'function'
  expression: string
  staticValue?: unknown
}

export interface NativeInjectSpec {
  key: string
  variable: string
  packetKey: string
  isPage: boolean
  defaultValue?: SetupStaticValue
  defaultGetter?: string
}

export const NATIVE_INJECT_ATTRIBUTE = 'fmp-inject'
export const NATIVE_INJECT_PROPERTY = 'fmpInject'

function nativeInjectRead(spec: NativeInjectSpec, forData = false): t.CallExpression {
  return t.callExpression(t.memberExpression(t.identifier('__fmpComposition'), t.identifier('readInject')), [
    t.thisExpression(),
    spec.isPage ? t.nullLiteral() : t.memberExpression(
      t.memberExpression(t.thisExpression(), t.identifier('properties')),
      t.identifier(NATIVE_INJECT_PROPERTY)
    ),
    t.stringLiteral(spec.packetKey),
    t.stringLiteral(spec.variable),
    spec.defaultValue === undefined ? t.unaryExpression('void', t.numericLiteral(0)) : t.valueToNode(spec.defaultValue),
    t.booleanLiteral(forData)
  ])
}

export function buildNativeInjectRead(spec: NativeInjectSpec): string {
  return generateCode(nativeInjectRead(spec, true)).code
}

export function extractNativeProvideInject(
  ast: t.File,
  filename: string,
  inputRoot: string
): { nativeProvides: NativeProvideSpec[]; nativeInjects: NativeInjectSpec[] } {
  const isPage = isPageComponent(filename)
  const reactiveNames = new Set<string>()
  const nativeProvides: NativeProvideSpec[] = []
  const nativeInjects: NativeInjectSpec[] = []
  const injectBindings = new Map<Binding, NativeInjectSpec>()

  traverseAST(ast, {
    VariableDeclarator(path) {
      if (!isSetupDeclaration(path.parentPath)) return
      const { id, init } = path.node
      if (!t.isIdentifier(id) || !t.isCallExpression(init)) return
      const api = getVueCallName(init, path.scope)
      if (api === 'ref' || api === 'reactive' || api === 'computed') reactiveNames.add(id.name)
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
          const staticValue = readStaticScriptValue(value)
          if (staticValue !== undefined) {
            nativeProvides.push({ ...key, valueKind: 'static', expression: '', staticValue })
          } else if (t.isIdentifier(value) && reactiveNames.has(value.name)) {
            nativeProvides.push({ ...key, valueKind: 'reactive', expression: value.name })
          } else if (t.isArrowFunctionExpression(value) || t.isFunctionExpression(value)) {
            const id = program.scope.generateUidIdentifier('fmpProvideFunction')
            program.pushContainer('body', t.variableDeclaration('const', [t.variableDeclarator(id, value)]))
            nativeProvides.push({ ...key, valueKind: 'function', expression: id.name })
          } else if (t.isIdentifier(value) && getSetupFunction(value.name, program.scope)) {
            nativeProvides.push({ ...key, valueKind: 'function', expression: value.name })
          } else {
            continue
          }
          toRemove.push(stmt)
        } else if (stmt.isVariableDeclaration()) {
          for (const decl of stmt.get('declarations')) {
            const { id, init } = decl.node
            if (!t.isIdentifier(id) || !t.isCallExpression(init) || getVueCallName(init, program.scope) !== 'inject') continue
            const key = resolveInjectionKey(init.arguments[0], program.scope, filename, inputRoot)
            if (!key) continue
            const parsed = parseInjectCall({ ...key, variable: id.name, isPage }, init, program.scope, filename)
            if (!parsed) continue
            nativeInjects.push(parsed)
            const binding = program.scope.getBinding(id.name)
            if (binding) injectBindings.set(binding, parsed)
            toRemove.push(decl)
          }
        }
      }

      for (const [binding, spec] of injectBindings) {
        for (const refPath of binding.referencePaths) {
          const parent = refPath.parentPath
          if (parent?.isMemberExpression() && parent.node.object === refPath.node &&
            (parent.node.computed ? t.isStringLiteral(parent.node.property, { value: 'value' }) :
              t.isIdentifier(parent.node.property, { name: 'value' }))) {
            parent.replaceWith(nativeInjectRead(spec))
          } else {
            refPath.replaceWith(nativeInjectRead(spec))
          }
        }
      }

      for (const stmt of toRemove) stmt.remove()
      if (toRemove.length) program.scope.crawl()
      program.skip()
    }
  })

  return { nativeProvides, nativeInjects }
}

function getSetupFunction(name: string, scope: Scope) {
  const binding = scope.getBinding(name)
  if (!binding?.constant) return
  const path = binding.path
  if (path.isFunctionDeclaration() && isSetupDeclaration(path)) return path.node
  if (path.isVariableDeclarator() && isSetupDeclaration(path.parentPath)) {
    const fn = path.node.init
    if (t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn)) return fn
  }
  return undefined
}

function parseInjectCall(
  spec: NativeInjectSpec,
  node: t.CallExpression,
  scope: Scope,
  filename: string
): NativeInjectSpec | null {
  const [, value, factory] = node.arguments
  if (node.arguments.length > 3 || (factory && !t.isBooleanLiteral(factory))) return null
  if (!value || (t.isIdentifier(value, { name: 'undefined' }) && !scope.getBinding('undefined'))) return spec
  const binding = t.isIdentifier(value) ? scope.getBinding(value.name) : undefined
  const staticValue = readStaticScriptValue(binding?.kind === 'const' && binding.constant &&
    binding.path.isVariableDeclarator() ? binding.path.node.init : value)
  if (staticValue !== undefined) return { ...spec, defaultValue: staticValue }
  const asFactory = t.isBooleanLiteral(factory, { value: true })
  if (t.isArrowFunctionExpression(value) || t.isFunctionExpression(value)) {
    const code = printNativeFunction(value, filename)
    return { ...spec, defaultGetter: asFactory ? `(${code}).call(this)` : code }
  }
  if (t.isIdentifier(value) && getSetupFunction(value.name, scope)) {
    const method = `this[${JSON.stringify(value.name)}]`
    return { ...spec, defaultGetter: asFactory ? `${method}()` : `${method}.bind(this)` }
  }
  return null
}
