import type { Binding, NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName, isInjectRefDefault, isSetupDeclaration } from './script-binding-utils.js'
import { getStaticPropertyKey, isSetupContainerLiteral, readStaticScriptValue } from './script-static-value.js'
import type { CompositionApiWarning } from './script-composition-api-utils.js'
import { createValidatedEmit } from './script-native-emit-validator.js'

export function lowerMacroReferences(ast: t.File, filename: string, writableSetup = new Set<string>(),
  validateEmitPayloads = false): CompositionApiWarning[] {
  const emitBindings = new Map<Binding, { definition?: t.ObjectExpression; method?: t.Identifier }>()
  const emitMethods: t.FunctionDeclaration[] = []
  const warnings: CompositionApiWarning[] = []
  const modelBindings = new Map<Binding, string>()
  const propBindings = new Map<Binding, { property?: string }>()
  const methodBindings = new Set<Binding>()
  const reactiveBindings = new Set<Binding>()
  const refBindings = new Set<Binding>()
  const staticBindings = new Set<Binding>()
  const writableBindings = new Set<Binding>()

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
      if (t.isIdentifier(id) && (macro === 'ref' || macro === 'useTemplateRef')) refBindings.add(binding)
      if (macro === 'defineEmits' && t.isIdentifier(id)) {
        const definition = init.arguments[0]
        emitBindings.set(binding, validateEmitPayloads && t.isObjectExpression(definition) ? { definition } : {})
        if (t.isObjectExpression(definition)) {
          init.arguments[0] = t.arrayExpression(definition.properties.flatMap(prop => {
            if (!t.isObjectProperty(prop) && !t.isObjectMethod(prop)) return []
            const key = getStaticPropertyKey(prop)
            return key === undefined ? [] : [t.stringLiteral(key)]
          }))
        }
      }
      if (macro === 'defineModel') {
        const name = init.arguments[0]
        modelBindings.set(binding, t.isStringLiteral(name) ? name.value : 'modelValue')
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
      const prop = binding ? propBindings.get(binding) : undefined
      if (prop) {
        path.replaceWith(prop.property === undefined
          ? t.memberExpression(t.thisExpression(), t.identifier('properties'))
          : modelData(prop.property))
      } else if (binding && isInstanceExpression(path)) {
        if (writableBindings.has(binding)) {
          path.replaceWith(writableValue(path.node.name))
        } else if (reactiveBindings.has(binding) || refBindings.has(binding)) {
          path.replaceWith(t.memberExpression(t.thisExpression(), t.identifier(path.node.name)))
        } else if (staticBindings.has(binding)) {
          path.replaceWith(modelData(path.node.name))
        }
      }
    },
    'CallExpression|OptionalCallExpression'(path) {
      if (!path.isCallExpression() && !path.isOptionalCallExpression()) return
      const callee = path.node.callee
      if (!t.isIdentifier(callee)) return

      const binding = path.scope.getBinding(callee.name)
      const emit = binding ? emitBindings.get(binding) : undefined
      if (emit) {
        if (path.node.arguments.length > 2 || path.node.arguments.some(arg => t.isSpreadElement(arg))) {
          warnings.push({
            api: 'defineEmits', line: path.node.loc?.start.line,
            message: '微信自定义事件只接收一个 payload；请将多个参数合并为一个数组或对象'
          })
        }
        if (emit.definition && !emit.method) {
          const scope = path.scope.getProgramParent()
          emit.method = scope.generateUidIdentifier('fmpValidatedEmit')
          emitMethods.push(createValidatedEmit(scope, emit.method, emit.definition))
        }
        path.node.callee = t.memberExpression(t.thisExpression(), emit.method ? t.cloneNode(emit.method) : t.identifier('triggerEvent'))
      } else if (binding && methodBindings.has(binding) && isInstanceExpression(path)) {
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
      const name = binding ? modelBindings.get(binding) : undefined
      if (name === undefined) return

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
  ast.program.body.push(...emitMethods)
  return warnings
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
  const data = t.memberExpression(t.thisExpression(), t.identifier('data'))
  return t.isValidIdentifier(name) ? t.memberExpression(data, t.identifier(name)) :
    t.memberExpression(data, t.stringLiteral(name), true)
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
