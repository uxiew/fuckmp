import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName, isSetupDeclaration } from './script-binding-utils.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
import { getStaticPropertyKey } from './script-static-value.js'

export function validateNativeExpose(ast: t.File, filename: string, isPage: boolean): void {
  let seen = false
  traverseAST(ast, {
    CallExpression(path) {
      if (getVueCallName(path.node, path.scope) !== 'defineExpose') return
      const fail = (): never => {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line,
          '原生 defineExpose 仅支持组件 setup 顶层静态对象；请先声明公开的变量或方法，再使用 defineExpose({ count, open })', filename)
      }
      if (seen || isPage || /(?:^|[/\\])app\.vue$/i.test(filename) || !path.parentPath.isExpressionStatement() ||
        !path.parentPath.parentPath.isProgram() || path.node.arguments.length !== 1 ||
        !t.isObjectExpression(path.node.arguments[0])) return fail()
      seen = true
      for (const property of path.node.arguments[0].properties) {
        if (!t.isObjectProperty(property) || property.computed || getStaticPropertyKey(property) === '__proto__' ||
          !t.isIdentifier(property.value)) return fail()
        const binding = path.scope.getBinding(property.value.name)
        if (!(binding?.path.isFunctionDeclaration() && isSetupDeclaration(binding.path)) &&
          !(binding?.path.isVariableDeclarator() && isSetupDeclaration(binding.path.parentPath))) return fail()
      }
    }
  })
}
