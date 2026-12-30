import * as t from '@babel/types'
import type { NodePath } from '@babel/traverse'
import { generateCode, parseScript, traverseAST } from '@/utils/ast-utils.js'
import type { TransformContext } from '@/types/index.js'
import type { VariableInfo } from '@/parser/script-parser.js'
import { nativeAttrProperty, slotPresenceProperty } from '@/utils/native-attrs.js'
import { NATIVE_INJECT_PROPERTY } from '@/parser/script-provide-inject-utils.js'
import { isProjectedProps, isStaticPropsMemberObject, staticPropsMemberKey } from '@/parser/script-native-props.js'

const globals = new Set([
  '__fmpComposition',
  'undefined', 'NaN', 'Infinity', 'Math', 'Date', 'JSON', 'Object', 'Array',
  'String', 'Number', 'Boolean', 'BigInt', 'RegExp', 'Map', 'Set',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Intl'
])

type WholePropsAccess = NodePath<t.CallExpression | t.MemberExpression | t.OptionalMemberExpression>

function replaceWholeProps(access: WholePropsAccess, props: string[]): void {
  const instance = t.isCallExpression(access.node) ? access.node.arguments[0] : access.node.object
  access.replaceWith(t.callExpression(t.memberExpression(t.identifier('__fmpComposition'), t.identifier('snapshotProps')), [
    t.cloneNode(instance as t.Expression), t.arrayExpression(props.map(prop => t.stringLiteral(prop)))
  ]))
}

function projectSetupComputed(getter: string, props: string[]): string {
  const ast = parseScript(`(${getter})`)
  const statement = ast.program.body[0] as t.ExpressionStatement
  const visit = (access: NodePath<t.MemberExpression | t.OptionalMemberExpression>) => {
    if (t.isThisExpression(access.node.object) && staticPropsMemberKey(access.node) === 'properties' && !isStaticPropsMemberObject(access)) {
      replaceWholeProps(access, props)
    }
  }
  traverseAST(ast, {
    MemberExpression: visit,
    OptionalMemberExpression: visit,
    CallExpression(path) { if (isProjectedProps(path.node)) replaceWholeProps(path, props) }
  })
  return generateCode(statement.expression).code
}

export function applyComputedDependencies(context: TransformContext, variables: Map<string, VariableInfo>): void {
  const direct = new Map<string, { paths: Set<string>; computed: Set<string>; unknown: boolean; dynamicInject: boolean }>()
  const props = [
    ...Object.keys(context.props),
    ...Array.from(context.nativeAttrs?.keys ?? [], nativeAttrProperty),
    ...(context.hasNativeSlotPresence || context.nativeSlots?.keys.size ? [slotPresenceProperty] : [])
  ]
  const declaredProps = Object.keys(context.props).filter(prop => prop !== NATIVE_INJECT_PROPERTY)
  const observedProps = new Set<string>()
  for (const [name, computed] of Object.entries(context.computed)) {
    const dependencies = { paths: new Set<string>(), computed: new Set<string>(), unknown: false, dynamicInject: false }
    const wholeProps: WholePropsAccess[] = []
    direct.set(name, dependencies)
    function readWholeProps(access: WholePropsAccess): void {
      declaredProps.forEach(prop => dependencies.paths.add(prop))
      wholeProps.push(access)
    }
    function readInstanceAccess(access: NodePath | null): void {
      if (!access || (!access.isMemberExpression() && !access.isOptionalMemberExpression())) {
        dependencies.unknown = true
        return
      }
      const key = staticPropsMemberKey(access.node)
      const next = access.parentPath
      const field = (next.isMemberExpression() || next.isOptionalMemberExpression()) &&
        next.node.object === access.node ? staticPropsMemberKey(next.node) : undefined
      if (key === 'properties' || key === 'data') {
        if (key === 'properties' && field === undefined) {
          readWholeProps(access)
        } else if (field === undefined) {
          dependencies.unknown = true
        } else if (key === 'data' && Object.hasOwn(context.computed, field)) {
          dependencies.computed.add(field)
        } else {
          dependencies.paths.add(field)
        }
      } else if (key !== undefined && Object.hasOwn(context.computed, key)) {
        dependencies.computed.add(key)
      } else if (key !== undefined && context.reactiveVariables?.has(key)) {
        const initial = context.setupInitializers?.get(key)
        const value = initial?.kind === 'static' ? initial.value : undefined
        const knownField = context.reactiveVariables.get(key)?.type === 'reactive' &&
          field !== undefined && value && typeof value === 'object' &&
          !Array.isArray(value) && Object.hasOwn(value, field)
        dependencies.paths.add(knownField ? key + '.' + field : key)
      } else {
        dependencies.unknown = true
      }
    }
    try {
      const ast = parseScript(`function getter() { ${computed.getter ?? ''} }`)
      traverseAST(ast, {
        CallExpression(path) {
          if (!isProjectedProps(path.node)) return
          readWholeProps(path)
          path.skip()
        },
        ReferencedIdentifier(path) {
          if (!path.scope.getBinding(path.node.name) && !globals.has(path.node.name)) dependencies.unknown = true
        },
        ThisExpression(path) {
          const access = path.parentPath
          if (access.isCallExpression() && access.node.arguments[0] === path.node &&
            t.isMemberExpression(access.node.callee) && t.isIdentifier(access.node.callee.object, { name: '__fmpComposition' }) &&
            t.isIdentifier(access.node.callee.property, { name: 'readInject' })) {
            dependencies.paths.add(NATIVE_INJECT_PROPERTY)
            const variable = access.node.arguments[3]
            if (t.isStringLiteral(variable) && context.methods[`_fmpDefault_${variable.value}`]) {
              dependencies.dynamicInject = true
            }
            return
          }
          if (access.isVariableDeclarator() && t.isIdentifier(access.node.id)) {
            const alias = access.scope.getBinding(access.node.id.name)
            if (alias?.constant) {
              alias.referencePaths.forEach(ref => readInstanceAccess(ref.parentPath))
              return
            }
          }
          readInstanceAccess(access)
        }
      })
      if (wholeProps.length) {
        const setup = context.reactiveVariables?.get(name)
        if (setup?.type === 'computed' && typeof setup.initialValue === 'string') {
          setup.initialValue = projectSetupComputed(setup.initialValue, declaredProps)
        }
        wholeProps.forEach(access => replaceWholeProps(access, declaredProps))
        const getter = ast.program.body[0] as t.FunctionDeclaration
        computed.getter = generateCode(getter.body).code.slice(1, -1).trim()
      }
    } catch {
      dependencies.unknown = true
    }
  }

  for (const [name, computed] of Object.entries(context.computed)) {
    const paths = new Set<string>()
    const seen = new Set<string>()
    let unknown = false
    let dynamicInject = false
    function visit(key: string): void {
      if (seen.has(key)) return
      seen.add(key)
      const entry = direct.get(key)
      if (!entry) return
      unknown ||= entry.unknown
      dynamicInject ||= entry.dynamicInject
      entry.paths.forEach(path => paths.add(path))
      entry.computed.forEach(visit)
    }
    visit(name)
    computed.dependencies = unknown || dynamicInject ? null : [...paths]
    if (unknown) {
      const line = variables.get(name)?.line
      const warnings = context.scriptWarnings ??= []
      warnings.push({
        message: `computed ${name} 无法提取完整静态依赖；数据或属性更新时重新求值`,
        ...(line !== undefined && { line })
      })
    }
    for (const prop of props) {
      if (unknown || dynamicInject || paths.has(prop)) observedProps.add(prop)
    }
  }
  if (context.isPage) return
  for (const prop of observedProps) {
    const previous = context.watch[prop]
    context.watch[prop] = `function() {
    if (this.__computedReady) this._updateComputed([${JSON.stringify(prop)}]);
    ${typeof previous === 'string'
    ? `(${previous}).apply(this, arguments);`
    : "if (typeof this._queueWatchers === 'function') this._queueWatchers();"}
  }`
  }
}
