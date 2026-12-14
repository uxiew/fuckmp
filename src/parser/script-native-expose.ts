import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
import { getStaticPropertyKey, unwrapSetupLiteral } from './script-static-value.js'
import type { TransformContext } from '@/types/index.js'

export const nativeExposeArguments = new WeakMap<t.CallExpression, t.ObjectExpression>()
export const nativeExposedModelCalls = new WeakMap<t.ObjectProperty, t.CallExpression>()

export function validateNativeExpose(ast: t.File, filename: string, isPage: boolean): void {
  if (isPage || /(?:^|[/\\])app\.vue$/i.test(filename)) return
  let seen = false
  traverseAST(ast, {
    CallExpression(path) {
      if (getVueCallName(path.node, path.scope) !== 'defineExpose') return
      const fail = (): never => {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line,
          '原生 defineExpose 仅支持组件 setup 顶层静态对象；请先声明公开的变量或方法，再使用 defineExpose({ count, open })', filename)
      }
      if (seen || !path.parentPath.isExpressionStatement() ||
        !path.parentPath.parentPath.isProgram() || path.node.arguments.length !== 1 ||
        !t.isObjectExpression(path.node.arguments[0])) return fail()
      seen = true
      const argument = path.node.arguments[0]
      const preserved = t.objectExpression([])
      for (const property of argument.properties) {
        if (!t.isObjectProperty(property) || property.computed || getStaticPropertyKey(property) === '__proto__' ||
          !t.isIdentifier(property.value)) return fail()
        const binding = path.scope.getBinding(property.value.name)
        const entry = t.cloneNode(property, true)
        if (binding?.path.isVariableDeclarator()) {
          const { id, init } = binding.path.node
          const initializer = unwrapSetupLiteral(init)
          const api = t.isCallExpression(initializer) ? getVueCallName(initializer, binding.path.scope) : null
          const model = api === 'defineModel' && (t.isIdentifier(id) ||
            t.isArrayPattern(id) && t.isIdentifier(id.elements[0], { name: property.value.name }))
          const toRefs = api === 'toRefs' && t.isObjectPattern(id)
          if ((!t.isIdentifier(id) && !toRefs && !model) || api && ['defineProps', 'withDefaults', 'inject'].includes(api)) {
            throw new NativeFunctionCodegenError(path.node.loc?.start.line,
              `原生 defineExpose 无法直接公开 "${property.value.name}"；请通过 setup 函数读取该绑定并公开该函数`, filename)
          }
          if (model && t.isCallExpression(init)) nativeExposedModelCalls.set(entry, init)
        }
        if (!(binding?.path.isFunctionDeclaration() && isSetupDeclaration(binding.path)) &&
          !(binding?.path.isVariableDeclarator() && isSetupDeclaration(binding.path.parentPath))) return fail()
        preserved.properties.push(entry)
      }
      nativeExposeArguments.set(path.node, preserved)
    }
  })
}

export function validateEmittedExpose(context: TransformContext, line: number): void {
  const entries = context.expose.native
  if (!Array.isArray(entries)) return
  for (const [, name, model] of entries) {
    if (model && Object.hasOwn(context.props, name)) continue
    if (Object.hasOwn(context.methods, name) || context.reactiveVariables?.has(name) ||
      Object.hasOwn(context.data, name) || Object.hasOwn(context.computed, name)) continue
    throw new NativeFunctionCodegenError(line,
      `原生 defineExpose 无法公开未生成的绑定 "${name}"；请公开可编译的 setup 变量或函数`, context.filename)
  }
}
