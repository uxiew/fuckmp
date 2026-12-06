import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
import { getVueCallName, getVueImportName, isSetupCall, isSetupDeclaration, loweredComposableApis } from './script-binding-utils.js'

export function lowerNativeCompositionBoundaries(ast: t.File, filename: string): WeakSet<t.CallExpression> {
  const shallowReactive = new WeakSet<t.CallExpression>()
  traverseAST(ast, {
    ReferencedIdentifier(path) {
      const name = path.node.name
      const declaration = path.scope.getBinding(name)?.path
      if (!declaration?.isVariableDeclarator() || !isSetupDeclaration(declaration.parentPath)) return
      const method = path.findParent(parent => parent.isObjectMethod())
      if (!method || path.findParent(parent => parent.isTSType())) return
      let container = method.parentPath
      while (container && (container.isObjectExpression() || container.isObjectProperty() ||
        container.isArrayExpression() || container.isTSAsExpression() || container.isTSSatisfiesExpression() ||
        container.isTSTypeAssertion() || container.isTSNonNullExpression() || container.isParenthesizedExpression())) {
        if (container.node === declaration.node.init) {
          throw new NativeFunctionCodegenError(path.node.loc?.start.line,
            `原生实例不支持对象方法引用自身的 setup 绑定 ${name}；请将该方法拆成 setup 顶层函数`, filename)
        }
        container = container.parentPath
      }
    },
    CallExpression(path) {
      const api = getVueCallName(path.node, path.scope) ?? namespaceApi(path)
      const declaration = path.parentPath
      if (api === 'effectScope') {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line,
          '原生实例不支持 effectScope；请使用顶层 watch / watchEffect 并调用返回的停止函数', filename)
      }
      if (api === 'defineSlots') {
        const id = declaration.isVariableDeclarator() ? declaration.node.id : undefined
        const reads = t.isIdentifier(id) ? declaration.scope.getBinding(id.name)?.referencePaths ?? [] : []
        if (!isSetupCall(path) || (id && !t.isIdentifier(id)) ||
          reads.some(read => !read.findParent(parent => parent.isTSTypeQuery()))) {
          throw new NativeFunctionCodegenError(path.node.loc?.start.line,
            '原生实例只支持 defineSlots 类型声明，不提供可读取的 slots 对象；请在模板中使用静态 <slot>', filename)
        }
      }
      if (api !== 'shallowReactive') return
      if (!declaration.isVariableDeclarator() || declaration.node.init !== path.node ||
        !t.isIdentifier(declaration.node.id) || !isSetupDeclaration(declaration.parentPath) ||
        path.node.arguments.length !== 1 || !t.isExpression(path.node.arguments[0])) {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line,
          'shallowReactive 仅支持 setup 顶层变量初始化；请改用 const state = shallowReactive({...})', filename)
      }
      loweredComposableApis.set(path.node, 'reactive')
      shallowReactive.add(path.node)
    }
  })
  return shallowReactive
}

function namespaceApi({ node, scope }: NodePath<t.CallExpression>): string | null {
  const { callee } = node
  if (!t.isMemberExpression(callee) || !t.isIdentifier(callee.object) ||
    getVueImportName(scope.getBinding(callee.object.name)?.path) !== '*') return null
  if (callee.computed) return t.isStringLiteral(callee.property) ? callee.property.value : null
  return t.isIdentifier(callee.property) ? callee.property.name : null
}
