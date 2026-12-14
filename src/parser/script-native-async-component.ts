import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueImportName } from './script-binding-utils.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'

export const nativeAsyncLoaders = new WeakMap<t.Statement, number>()

export function lowerNativeAsyncComponents(ast: t.File, filename: string): void {
  const imports = new Map<t.Statement, t.ImportDeclaration>()
  traverseAST(ast, {
    CallExpression(path) {
      const { callee, arguments: args } = path.node
      const api = t.isIdentifier(callee) ? getVueImportName(path.scope.getBinding(callee.name)?.path) :
        t.isMemberExpression(callee) && !callee.computed && t.isIdentifier(callee.object) &&
          getVueImportName(path.scope.getBinding(callee.object.name)?.path) === '*' && t.isIdentifier(callee.property)
          ? callee.property.name : null
      if (api !== 'defineAsyncComponent') return
      const declarator = path.parentPath
      const statement = declarator.parentPath
      const loader = args[0]
      const body = t.isArrowFunctionExpression(loader) && !loader.async && loader.params.length === 0 ? loader.body : undefined
      const source = t.isImportExpression(body) && !body.options ? body.source :
        t.isCallExpression(body) && t.isImport(body.callee) && body.arguments.length === 1 ? body.arguments[0] : undefined
      if (!declarator.isVariableDeclarator() || declarator.node.init !== path.node || !t.isIdentifier(declarator.node.id) ||
        !statement?.isVariableDeclaration({ kind: 'const' }) || statement.node.declarations.length !== 1 ||
        !statement.parentPath.isProgram() || args.length !== 1 || !t.isStringLiteral(source) ||
        !/^(?:\.{1,2}|[@~])\/.*\.vue$/.test(source.value)) {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line,
          '原生 defineAsyncComponent 仅能静态注册本地 Vue 组件；请使用 const Card = defineAsyncComponent(() => import("./Card.vue")) 或静态 import', filename)
      }
      const local = t.identifier(declarator.node.id.name)
      const lowered = t.inherits(t.importDeclaration([t.importDefaultSpecifier(local)], source), statement.node)
      nativeAsyncLoaders.set(lowered, path.node.loc?.start.line ?? 1)
      imports.set(statement.node, lowered)
    }
  })
  if (!imports.size) return
  traverseAST(ast, {
    Program(path) {
      path.node.body = path.node.body.map(statement => imports.get(statement) ?? statement)
      path.scope.crawl()
      path.stop()
    }
  })
}
