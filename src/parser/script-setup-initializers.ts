import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import type { SetupInitializer } from '@/types/compiler.js'
import { generateCode, traverseAST } from '@/utils/index.js'
import { NativeFunctionCodegenError, printNativeFunction } from './native-function-codegen.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import { needsExecutableSetupLiteral, readStaticScriptValue } from './script-static-value.js'
import { isProjectedProps, nativePropsKeysBinding } from './script-native-props.js'

export function collectSetupInitializers(ast: t.File, filename: string,
  writableSetup: ReadonlySet<string>, moduleIdentifier?: string): Map<string, SetupInitializer> {
  const initializers = new Map<string, SetupInitializer>()
  const refKinds = new Map<string, string>()
  const containers = new Map<string, { value: t.Expression; declaration: NodePath<t.VariableDeclarator>; customFactory?: true }>()
  traverseAST(ast, {
    VariableDeclarator(path) {
      const { id, init } = path.node
      if (!t.isIdentifier(id) || !isSetupDeclaration(path.parentPath) ||
        t.isFunctionExpression(init) || t.isArrowFunctionExpression(init)) return
      const macro = t.isCallExpression(init) ? getVueCallName(init, path.scope) : null
      if (macro === 'customRef' && t.isCallExpression(init) && t.isExpression(init.arguments[0])) {
        initializers.set(id.name, { kind: 'deferred', expression: '' })
        containers.set(id.name, { value: init.arguments[0], declaration: path, customFactory: true })
        refKinds.set(id.name, 'ref')
        return
      }
      if (macro === 'useTemplateRef') {
        initializers.set(id.name, { kind: 'static', value: null })
        refKinds.set(id.name, 'ref')
        return
      }
      if (macro && macro !== 'ref' && macro !== 'reactive') return
      const value = macro && t.isCallExpression(init) ? init.arguments[0] : init
      const staticValue = readStaticScriptValue(value)
      if (staticValue !== undefined || (!value && macro !== 'reactive') ||
        (t.isIdentifier(value, { name: 'undefined' }) && !path.scope.getBinding('undefined'))) {
        initializers.set(id.name, { kind: 'static', value: staticValue, ...(writableSetup.has(id.name) && { writable: true }) })
      } else if (t.isExpression(value) && needsExecutableSetupLiteral(value)) {
        initializers.set(id.name, { kind: 'deferred', expression: '', ...(writableSetup.has(id.name) && { writable: true }) })
        containers.set(id.name, { value, declaration: path })
      } else {
        const expression = t.isExpression(value) ? lowerExpression(value, path, initializers, refKinds, moduleIdentifier) : null
        if (expression) {
          initializers.set(id.name, {
            kind: 'deferred',
            expression: generateCode(expression, { comments: false }).code,
            ...(writableSetup.has(id.name) && { writable: true })
          })
        } else {
          const line = value?.loc?.start.line ?? id.loc?.start.line
          initializers.set(id.name, {
            kind: 'unsupported',
            reason: '初始表达式无法在原生实例中执行',
            ...(line !== undefined && { line })
          })
        }
      }
      if (macro) refKinds.set(id.name, macro)
    }
  })

  for (const [name, { value, declaration, customFactory }] of containers) {
    const expression = lowerSetupContainer(value, declaration, initializers, refKinds, filename, customFactory)
    initializers.set(name, { kind: 'deferred', expression, ...(writableSetup.has(name) && { writable: true }) })
  }

  traverseAST(ast, {
    ReferencedIdentifier(path) {
      const name = path.node.name
      const initial = initializers.get(name)
      if (initial?.kind !== 'deferred' || initial.writable || refKinds.has(name) || !path.getFunctionParent() ||
        path.findParent(parent => parent.isTSType())) return
      const binding = path.scope.getBinding(name)
      if (binding?.path.isVariableDeclarator() && isSetupDeclaration(binding.path.parentPath)) {
        path.replaceWith(instanceValue(name))
      }
    }
  })
  return initializers
}

function lowerSetupContainer(
  expression: t.Expression,
  declaration: NodePath<t.VariableDeclarator>,
  initializers: ReadonlyMap<string, SetupInitializer>,
  refKinds: ReadonlyMap<string, string>,
  filename: string,
  customFactory?: true
): string {
  const file = t.file(t.program([t.expressionStatement(t.cloneNode(expression))]))
  let instance: t.Identifier | undefined
  function unsupported(path: NodePath, name: string): never {
    throw new NativeFunctionCodegenError(path.node.loc?.start.line ?? expression.loc?.start.line,
      '原生 setup 字面量初始化无法访问 ' + name + '；请改用静态导入、原生全局函数或已映射的 setup 绑定', filename)
  }
  function checkWrite(path: NodePath): void {
    for (const paths of Object.values(path.getBindingIdentifierPaths(true))) {
      for (const id of paths) {
        if (!id.scope.getBinding(id.node.name) && declaration.scope.getBinding(id.node.name)) {
          unsupported(id, id.node.name)
        }
      }
    }
  }
  traverseAST(file, {
    Import(path) { unsupported(path, 'import()') },
    AssignmentExpression(path) { checkWrite(path.get('left')) },
    ForInStatement(path) { if (!t.isVariableDeclaration(path.node.left)) checkWrite(path.get('left')) },
    ForOfStatement(path) { if (!t.isVariableDeclaration(path.node.left)) checkWrite(path.get('left')) },
    ThisExpression(path) {
      if (customFactory && !path.node.loc) {
        instance ??= declaration.scope.generateUidIdentifier('instance')
        path.replaceWith(t.cloneNode(instance))
      } else if (path.node.loc && !path.findParent(parent => parent.isFunction() && !parent.isArrowFunctionExpression())) {
        path.replaceWith(t.unaryExpression('void', t.numericLiteral(0)))
      }
    },
    ReferencedIdentifier(path) {
      if (path.findParent(parent => parent.isTSType())) return
      const name = path.node.name
      if (path.scope.getBinding(name) || (name === 'arguments' &&
        path.findParent(parent => parent.isFunction() && !parent.isArrowFunctionExpression()))) return
      const binding = declaration.scope.getBinding(name)
      if (!binding) {
        if (name === 'window' && !path.parentPath.isUnaryExpression({ operator: 'typeof', argument: path.node })) {
          unsupported(path, name)
        }
        return
      }
      const parent = path.parentPath
      const fn = binding?.path.isFunctionDeclaration() && isSetupDeclaration(binding.path) ? binding.path.node :
        binding?.constant && binding.path.isVariableDeclarator() && isSetupDeclaration(binding.path.parentPath)
          ? binding.path.node.init : null
      if (t.isFunctionDeclaration(fn) || t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn)) {
        const access = instanceValue(name)
        const receiver = customFactory ? (instance ??= declaration.scope.generateUidIdentifier('instance')) : t.thisExpression()
        access.object = t.cloneNode(receiver)
        path.replaceWith(parent.isCallExpression({ callee: path.node }) || parent.isOptionalCallExpression({ callee: path.node })
          ? access
          : t.callExpression(t.memberExpression(access, t.identifier('bind')), [t.cloneNode(receiver)]))
        return
      }
      const initial = initializers.get(name)
      if (initial && initial.kind !== 'unsupported' && binding?.path.isVariableDeclarator() &&
        binding.path.node !== declaration.node && isSetupDeclaration(binding.path.parentPath)) {
        const access = setupValue(name, initial, refKinds)
        if (customFactory) {
          let root = access
          while (t.isMemberExpression(root.object)) root = root.object
          instance ??= declaration.scope.generateUidIdentifier('instance')
          root.object = t.cloneNode(instance)
        }
        path.replaceWith(access)
        return
      }
      unsupported(path, name)
    }
  })
  const value = (file.program.body[0] as t.ExpressionStatement).expression
  const initialize = t.functionExpression(null, instance ? [instance] : [], t.blockStatement([t.returnStatement(value)]))
  return '(' + printNativeFunction(initialize, filename) + (instance ? ').call(this, this)' : ').call(this)')
}

function lowerExpression(
  expression: t.Expression,
  declaration: NodePath<t.VariableDeclarator>,
  initializers: ReadonlyMap<string, SetupInitializer>,
  refKinds: ReadonlyMap<string, string>,
  moduleIdentifier?: string
): t.Expression | null {
  const clone = t.cloneNode(expression)
  const file = t.file(t.program([t.expressionStatement(clone)]))
  let supported = true
  traverseAST(file, {
    enter(path) {
      const node = path.node
      if (path.isTSAsExpression() || path.isTSSatisfiesExpression() || path.isTSTypeAssertion() ||
        path.isTSNonNullExpression()) {
        path.replaceWith(path.node.expression)
        return
      }
      if (!t.isProgram(node) && !t.isExpressionStatement(node) && !t.isIdentifier(node) &&
        !t.isThisExpression(node) && !t.isStringLiteral(node) && !t.isNumericLiteral(node) &&
        !t.isBooleanLiteral(node) && !t.isNullLiteral(node) && !t.isTemplateLiteral(node) && !t.isArrayExpression(node) &&
        !t.isObjectExpression(node) && !t.isObjectProperty(node) && !t.isTemplateElement(node) &&
        !t.isMemberExpression(node) && !t.isOptionalMemberExpression(node) &&
        !t.isCallExpression(node) && !t.isNewExpression(node) && !t.isUnaryExpression(node) && !t.isSequenceExpression(node) &&
        !t.isBinaryExpression(node) && !t.isLogicalExpression(node) && !t.isConditionalExpression(node)) {
        supported = false
        path.stop()
      }
    },
    ReferencedIdentifier(path) {
      const name = path.node.name
      const binding = declaration.scope.getBinding(name)
      const parent = path.parentPath
      if (!binding && name === moduleIdentifier) return
      if (name === nativePropsKeysBinding && isProjectedProps(parent.node)) return
      if (!binding && name === 'window' && parent.isUnaryExpression({ operator: 'typeof', argument: path.node })) return
      if (!binding && name === '__fmpComposition' && parent.isMemberExpression({ object: path.node })) return
      if (!binding && name === 'Date' &&
        (parent.isNewExpression({ callee: path.node }) || parent.isCallExpression({ callee: path.node }) ||
          parent.isMemberExpression({ object: path.node }))) return
      const fn = binding?.path.isFunctionDeclaration() && isSetupDeclaration(binding.path) ? binding.path.node :
        binding?.path.isVariableDeclarator() && isSetupDeclaration(binding.path.parentPath) ? binding.path.node.init : null
      if ((t.isFunctionDeclaration(fn) || t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn)) &&
        !fn.async && !fn.generator &&
        parent.isCallExpression({ callee: path.node })) {
        parent.node.callee = instanceValue(name)
        return
      }
      const initial = initializers.get(name)
      if (initial && initial.kind !== 'unsupported' && binding?.path.isVariableDeclarator() &&
        binding.path.node !== declaration.node && isSetupDeclaration(binding.path.parentPath)) {
        path.replaceWith(setupValue(name, initial, refKinds))
        return
      }
      supported = false
      path.stop()
    }
  })
  return supported ? (file.program.body[0] as t.ExpressionStatement).expression : null
}

function setupValue(name: string, initial: Exclude<SetupInitializer, { kind: 'unsupported' }>,
  refKinds: ReadonlyMap<string, string>): t.MemberExpression {
  return initial.writable ? t.memberExpression(instanceValue('_fmpWritableSetup'), t.identifier(name)) :
    refKinds.has(name) || initial.kind === 'deferred' ? instanceValue(name) : instanceData(name)
}

function instanceValue(name: string): t.MemberExpression {
  return t.memberExpression(t.thisExpression(), t.identifier(name))
}

function instanceData(name: string): t.MemberExpression {
  return t.memberExpression(t.memberExpression(t.thisExpression(), t.identifier('data')), t.identifier(name))
}
