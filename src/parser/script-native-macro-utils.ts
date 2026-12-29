import type { Binding, NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName, isInjectRefDefault, isSetupDeclaration, loweredComposableApis } from './script-binding-utils.js'
import { getStaticPropertyKey, isSetupContainerLiteral, readStaticScriptValue, unwrapSetupLiteral } from './script-static-value.js'
import type { CompositionApiWarning } from './script-composition-api-utils.js'
import { createValidatedEmit } from './script-native-emit-validator.js'
import { modelModifiersProperty, transformedModelBindings } from './script-macro-utils.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
import { loweredSetupCalls } from './script-injected-write-utils.js'
import { isStaticPropsMemberObject, projectNativeProps } from './script-native-props.js'

export function validateNativeToRefsSpread(ast: t.File, filename: string): void {
  traverseAST(ast, {
    SpreadElement(path) {
      const call = unwrapSetupLiteral(path.node.argument)
      if (!t.isCallExpression(call) || getVueCallName(call, path.scope) !== 'toRefs') return
      const source = unwrapSetupLiteral(call.arguments[0])
      const binding = t.isIdentifier(source) ? path.scope.getBinding(source.name) : undefined
      const init = binding?.path.isVariableDeclarator() ? unwrapSetupLiteral(binding.path.node.init) : undefined
      const api = t.isCallExpression(init) && binding ? getVueCallName(init, binding.path.scope) : null
      const name = t.isIdentifier(source) ? source.name : 'state'
      const inReturn = path.parentPath.isObjectExpression() && path.parentPath.parentPath.isReturnStatement()
      const alternative = inReturn
        ? '请在 <script setup> 顶层使用 toRef(state, "key") 声明需要的绑定，供模板直接使用'
        : api === 'defineProps' || api === 'withDefaults'
          ? `请直接读取 ${name}.key，或在 <script setup> 顶层使用 toRef(${name}, "key")`
          : `请在 <script setup> 顶层静态解构 const { key } = toRefs(${name})，或逐个声明 toRef(${name}, "key")`
      throw new NativeFunctionCodegenError(call.loc?.start.line, `原生 toRefs() 不支持展开；${alternative}`, filename)
    }
  })
}

export function lowerMacroReferences(ast: t.File, filename: string, writableSetup = new Set<string>(),
  validateEmitPayloads = false): CompositionApiWarning[] {
  const emitBindings = new Map<Binding, t.Identifier | undefined>()
  const emitMethods = new WeakMap<t.CallExpression, t.Identifier>()
  const warnings: CompositionApiWarning[] = []
  const modelBindings = new Map<Binding, { name: string; transformed?: string }>()
  const modifierBindings = new Map<Binding, string>()
  const propBindings = new Map<Binding, { property?: string }>()
  const methodBindings = new Set<Binding>()
  const reactiveBindings = new Set<Binding>()
  const refBindings = new Set<Binding>()
  const staticBindings = new Set<Binding>()
  const writableBindings = new Set<Binding>()

  traverseAST(ast, {
    Program(program) {
      const declarations: t.Statement[] = []
      for (const statement of program.get('body')) {
        if (!statement.isVariableDeclaration()) continue
        for (const path of statement.get('declarations')) {
          const { init, id } = path.node
          if (!t.isCallExpression(init)) continue
          const macro = getVueCallName(init, path.scope)
          if (macro === 'defineModel') {
            const computed = createModelComputed(path, init, filename)
            if (computed) declarations.push(computed)
          } else if (validateEmitPayloads && macro === 'defineEmits' && t.isObjectExpression(init.arguments[0]) && t.isIdentifier(id)) {
            const used = path.scope.getBinding(id.name)?.referencePaths.some(ref =>
              (ref.parentPath?.isCallExpression() || ref.parentPath?.isOptionalCallExpression()) && ref.key === 'callee')
            if (!used) continue
            const method = program.scope.generateUidIdentifier('fmpValidatedEmit')
            emitMethods.set(init, method)
            declarations.push(createValidatedEmit(program.scope, method, init.arguments[0]))
          }
        }
      }
      if (declarations.length) {
        program.pushContainer('body', declarations)
        program.scope.crawl()
      }
      program.stop()
    }
  })

  function rewriteTarget(path: NodePath): void {
    if (!isInstanceExpression(path)) return
    const targets = path.getBindingIdentifierPaths(true)
    for (const paths of Object.values(targets)) for (const identifier of paths) {
      const binding = identifier.scope.getBinding(identifier.node.name)
      if (binding && writableBindings.has(binding)) identifier.replaceWith(writableValue(identifier.node.name))
    }
  }

  traverseAST(ast, {
    FunctionDeclaration(path) {
      if (!isSetupDeclaration(path) || !path.node.id) return
      const binding = path.parentPath.scope.getBinding(path.node.id.name)
      if (binding) methodBindings.add(binding)
    },
    VariableDeclarator(path) {
      const { id, init } = path.node
      if (!isSetupDeclaration(path.parentPath)) return
      if (t.isIdentifier(id) && (t.isArrowFunctionExpression(init) || t.isFunctionExpression(init))) {
        const binding = path.scope.getBinding(id.name)
        if (binding?.constant) methodBindings.add(binding)
      }
      if (t.isIdentifier(id)) {
        const binding = path.scope.getBinding(id.name)
        const value = readStaticScriptValue(init)
        if (binding && value === undefined && isSetupContainerLiteral(init)) {
          writableBindings.add(binding)
          writableSetup.add(id.name)
        } else if (binding?.kind === 'const' && binding.constant && value !== undefined) {
          if (value && typeof value === 'object' && binding.referencePaths.some(path =>
            isInstanceExpression(path) || isRefInitializerArgument(path) || isSetupContainerReference(path))) {
            writableBindings.add(binding)
            writableSetup.add(id.name)
          } else {
            staticBindings.add(binding)
          }
        } else if ((binding?.kind === 'let' || binding?.kind === 'var') &&
          (!init || value !== undefined || (t.isIdentifier(init, { name: 'undefined' }) && !path.scope.getBinding('undefined'))) &&
          (binding.constantViolations.some(write => write.getFunctionParent()) ||
            (binding.constant && binding.referencePaths.some(path =>
              isInstanceExpression(path) || isSetupContainerReference(path))))) {
          writableBindings.add(binding)
          writableSetup.add(id.name)
        }
      }
      if (!t.isCallExpression(init)) return

      const macro = getVueCallName(init, path.scope)
      if (macro === 'defineProps' || macro === 'withDefaults') {
        if (t.isIdentifier(id)) {
          const binding = path.scope.getBinding(id.name)
          if (binding) propBindings.set(binding, {})
        } else if (macro === 'defineProps' && t.isObjectPattern(id)) {
          for (const prop of id.properties) {
            if (t.isRestElement(prop)) throw new NativeFunctionCodegenError(prop.loc?.start.line,
              'defineProps() 解构暂不支持 rest；请保留 props 对象并显式读取需要的属性', filename)
            if (!t.isObjectProperty(prop)) continue
            const property = getStaticPropertyKey(prop)
            const target = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value
            const binding = t.isIdentifier(target) ? path.scope.getBinding(target.name) : undefined
            if (binding && property !== undefined) propBindings.set(binding, { property })
          }
        }
      }

      const local = t.isArrayPattern(id) ? id.elements[0] : id
      if (!t.isIdentifier(local)) return
      const binding = path.scope.getBinding(local.name)
      if (!binding) return

      if (t.isIdentifier(id) && (macro === 'reactive' || macro === 'computed')) reactiveBindings.add(binding)
      if (t.isIdentifier(id) && (macro === 'ref' || macro === 'customRef' || macro === 'useTemplateRef')) refBindings.add(binding)
      if (macro === 'defineEmits' && t.isIdentifier(id)) {
        const definition = init.arguments[0]
        emitBindings.set(binding, emitMethods.get(init))
        if (t.isObjectExpression(definition)) {
          init.arguments[0] = t.arrayExpression(definition.properties.flatMap(prop => {
            if (!t.isObjectProperty(prop) && !t.isObjectMethod(prop)) return []
            const key = getStaticPropertyKey(prop)
            return key === undefined ? [] : [t.stringLiteral(key)]
          }))
        }
      }
      if (macro === 'defineModel') {
        const arg = init.arguments[0]
        const name = t.isStringLiteral(arg) ? arg.value : 'modelValue'
        const transformed = transformedModelBindings.get(init)
        modelBindings.set(binding, { name, ...(transformed && { transformed }) })
        const modifiers = t.isArrayPattern(id) ? id.elements[1] : undefined
        const modifier = t.isIdentifier(modifiers) ? path.scope.getBinding(modifiers.name) : undefined
        if (modifier) modifierBindings.set(modifier, modelModifiersProperty(name))
      }
    }
  })

  traverseAST(ast, {
    AssignmentExpression(path) { rewriteTarget(path.get('left')) },
    UpdateExpression(path) { rewriteTarget(path.get('argument')) },
    ForInStatement(path) { if (!t.isVariableDeclaration(path.node.left)) rewriteTarget(path.get('left')) },
    ForOfStatement(path) { if (!t.isVariableDeclaration(path.node.left)) rewriteTarget(path.get('left')) },
    ReferencedIdentifier(path) {
      if (path.findParent(parent => parent.isTSType())) return
      const binding = path.scope.getBinding(path.node.name)
      const modifiers = binding && modifierBindings.get(binding)
      const prop = binding ? propBindings.get(binding) : undefined
      if (modifiers) {
        path.replaceWith(instanceMember('properties', modifiers))
      } else if (prop) {
        path.replaceWith(prop.property !== undefined ? modelData(prop.property) :
          isStaticPropsMemberObject(path) ? instanceMember('properties') : projectNativeProps())
      } else if (binding && isInstanceExpression(path)) {
        if (writableBindings.has(binding)) {
          path.replaceWith(writableValue(path.node.name))
        } else if (reactiveBindings.has(binding) || refBindings.has(binding)) {
          path.replaceWith(t.memberExpression(t.thisExpression(), t.identifier(path.node.name)))
        } else if (staticBindings.has(binding)) {
          path.replaceWith(modelData(path.node.name))
        } else if (methodBindings.has(binding) &&
          !((path.parentPath?.isCallExpression() || path.parentPath?.isOptionalCallExpression()) &&
            path.parentPath.node.callee === path.node)) {
          if (path.parentPath?.isObjectProperty({ value: path.node, shorthand: true })) {
            path.parentPath.node.shorthand = false
          }
          const member = t.memberExpression(t.thisExpression(), t.identifier(path.node.name))
          path.replaceWith(t.callExpression(t.memberExpression(member, t.identifier('bind')), [t.thisExpression()]))
        }
      }
    },
    'CallExpression|OptionalCallExpression'(path) {
      if (!path.isCallExpression() && !path.isOptionalCallExpression()) return
      if (path.isCallExpression() && getVueCallName(path.node, path.scope) === 'watch') {
        const source = path.node.arguments[0]
        const sources = t.isArrayExpression(source) ? source.elements : path.node.arguments
        const count = t.isArrayExpression(source) ? sources.length : Math.min(1, sources.length)
        for (let index = 0; index < count; index++) {
          const element = sources[index]
          const binding = t.isIdentifier(element) && path.scope.getBinding(element.name)
          const model = binding && modelBindings.get(binding)
          if (model) sources[index] = t.arrowFunctionExpression([], model.transformed
            ? instanceMember(model.transformed, 'value') : modelData(model.name))
        }
      }
      const callee = path.node.callee
      if (!t.isIdentifier(callee)) return

      const binding = path.scope.getBinding(callee.name)
      if (binding && emitBindings.has(binding)) {
        if (path.node.arguments.length > 2 || path.node.arguments.some(arg => t.isSpreadElement(arg))) {
          warnings.push({
            api: 'defineEmits', line: path.node.loc?.start.line,
            message: '微信自定义事件只接收一个 payload；请将多个参数合并为一个数组或对象'
          })
        }
        const method = emitBindings.get(binding)
        path.node.callee = t.memberExpression(t.thisExpression(), method ? t.cloneNode(method) : t.identifier('triggerEvent'))
      } else if (binding && methodBindings.has(binding) && isInstanceExpression(path)) {
        loweredSetupCalls.set(path.node, callee.name)
        path.node.callee = t.memberExpression(t.thisExpression(), t.identifier(callee.name))
      }
    },
    MemberExpression(path) {
      const { object, property, computed } = path.node
      if (!t.isIdentifier(object) ||
        !(computed ? t.isStringLiteral(property, { value: 'value' }) : t.isIdentifier(property, { name: 'value' }))) {
        return
      }

      const binding = path.scope.getBinding(object.name)
      const model = binding ? modelBindings.get(binding) : undefined
      if (!model) return
      const { name, transformed } = model
      if (transformed) {
        path.replaceWith(instanceMember(transformed, 'value'))
        return
      }

      const parent = path.parentPath
      if (parent.isAssignmentExpression() && parent.node.left === path.node) {
        const { operator, right } = parent.node
        const update = operator === '=' ? right : modelBinaryValue(operator, name, right)
        lowerModelWrite(parent, name, update, filename)
      } else if (parent.isUpdateExpression()) {
        const op = parent.node.operator === '++' ? '+' : '-'
        lowerModelWrite(parent, name, t.binaryExpression(op, t.unaryExpression('+', modelData(name)), t.numericLiteral(1)), filename)
      } else {
        path.replaceWith(modelData(name))
      }
    }
  })
  return warnings
}

function createModelComputed(path: NodePath<t.VariableDeclarator>, call: t.CallExpression, filename: string): t.Statement | undefined {
  const fail = (node: t.Node, detail: string): never => {
    throw new NativeFunctionCodegenError(node.loc?.start.line ?? call.loc?.start.line, 'defineModel ' + detail, filename)
  }
  const { id } = path.node
  if (!t.isIdentifier(id) && !(t.isArrayPattern(id) && t.isIdentifier(id.elements[0]) &&
    id.elements.length <= 2 && (!id.elements[1] || t.isIdentifier(id.elements[1])))) {
    fail(id, '原生目标需要标识符或 [model, modifiers] 解构')
  }
  const first = call.arguments[0]
  const named = t.isStringLiteral(first)
  const name = named ? first.value : 'modelValue'
  const options = named ? call.arguments[1] : first
  if (!options) return
  if (!t.isObjectExpression(options)) return fail(options, '原生目标需要静态选项对象')
  const functions = new Map<string, t.ArrowFunctionExpression>()
  for (const property of options.properties) {
    if (t.isSpreadElement(property)) return fail(property, '原生目标不支持展开选项')
    const key = getStaticPropertyKey(property)
    if (!key) return fail(property, '原生目标需要静态选项键')
    if (key !== 'get' && key !== 'set') continue
    const fn = t.isObjectMethod(property) && property.kind === 'method' ? property :
      t.isObjectProperty(property) ? property.value : undefined
    if (!(t.isObjectMethod(fn) || t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn)) ||
      fn.async || (!t.isArrowFunctionExpression(fn) && fn.generator)) {
      return fail(property, `的 ${key} 需要内联同步函数`)
    }
    const arrow = t.arrowFunctionExpression(fn.params as t.ArrowFunctionExpression['params'], fn.body)
    functions.set(key, t.cloneNode(t.inherits(arrow, fn)))
  }
  if (!functions.size) return
  const key = path.scope.generateUidIdentifier('fmpModel')
  const input = path.scope.generateUidIdentifier('modelInput')
  const output = path.scope.generateUidIdentifier('modelOutput')
  const get = functions.get('get')
  const set = functions.get('set')
  const setter = t.arrowFunctionExpression([input], t.blockStatement([
    t.variableDeclaration('const', [t.variableDeclarator(output, set ? t.callExpression(set, [input]) : input)]),
    t.expressionStatement(t.callExpression(instanceMember('setData'), [
      t.objectExpression([t.objectProperty(t.stringLiteral(name), input)])
    ])),
    t.expressionStatement(t.callExpression(instanceMember('triggerEvent'), [t.stringLiteral(`update:${name}`), output]))
  ]))
  const computed = t.callExpression(t.identifier('computed'), [t.objectExpression([
    t.objectProperty(t.identifier('get'), t.arrowFunctionExpression([], get
      ? t.callExpression(get, [modelData(name)]) : modelData(name))),
    t.objectProperty(t.identifier('set'), setter)
  ])])
  loweredComposableApis.set(computed, 'computed')
  transformedModelBindings.set(call, key.name)
  return t.variableDeclaration('const', [t.variableDeclarator(key, computed)])
}

function writableValue(name: string): t.MemberExpression {
  return t.memberExpression(t.memberExpression(t.thisExpression(), t.identifier('_fmpWritableSetup')), t.identifier(name))
}

function isInstanceExpression(path: NodePath): boolean {
  return Boolean(path.getFunctionParent() || path.findParent(parent => parent.isCallExpression() && isInjectRefDefault(parent)))
}

function isRefInitializerArgument(path: NodePath): boolean {
  const call = path.parentPath
  return !!call?.isCallExpression() && call.node.arguments[0] === path.node &&
    call.parentPath.isVariableDeclarator({ init: call.node }) && isSetupDeclaration(call.parentPath.parentPath) &&
    getVueCallName(call.node, call.scope) === 'ref'
}

function isSetupContainerReference(path: NodePath): boolean {
  let container = path.parentPath
  while (container?.isArrayExpression() || container?.isObjectExpression() || container?.isObjectProperty()) {
    const parent = container.parentPath
    if (parent.isVariableDeclarator({ init: container.node })) return isSetupDeclaration(parent.parentPath)
    container = parent
  }
  return false
}

function modelData(name: string): t.MemberExpression {
  return instanceMember('data', name)
}

function instanceMember(root: string, field?: string): t.MemberExpression {
  const object = field === undefined ? t.thisExpression() : instanceMember(root)
  const key = field ?? root
  return t.isValidIdentifier(key) ? t.memberExpression(object, t.identifier(key)) :
    t.memberExpression(object, t.stringLiteral(key), true)
}

function modelBinaryValue(operator: t.AssignmentExpression['operator'], name: string, right: t.Expression) {
  if (operator === '&&=' || operator === '||=' || operator === '??=') return undefined
  return t.binaryExpression(operator.slice(0, -1) as t.BinaryExpression['operator'], modelData(name), right)
}

function lowerModelWrite(path: NodePath<t.AssignmentExpression | t.UpdateExpression>, name: string,
  value: t.Expression | undefined, filename: string): void {
  const expression = path.parentPath.isExpressionStatement() ? path.parentPath : undefined
  if (!expression || !path.getFunctionParent() || !value) {
    throw new Error(`${filename}:${path.node.loc?.start.line ?? '?'}: defineModel 只支持函数体中的独立 .value 赋值或自增/自减语句`)
  }

  const local = path.scope.generateUidIdentifier('modelValue')
  const invoke = (method: string, args: t.Expression[]) => t.expressionStatement(
    t.callExpression(t.memberExpression(t.thisExpression(), t.identifier(method)), args)
  )
  expression.replaceWith(t.blockStatement([
    t.variableDeclaration('const', [t.variableDeclarator(local, value)]),
    invoke('setData', [t.objectExpression([t.objectProperty(t.stringLiteral(name), t.cloneNode(local))])]),
    invoke('_updateComputed', []),
    invoke('triggerEvent', [t.stringLiteral(`update:${name}`), t.cloneNode(local)])
  ]))
}
