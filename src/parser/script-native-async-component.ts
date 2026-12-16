import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueImportName } from './script-binding-utils.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'

export const nativeAsyncLoaders = new WeakMap<t.Statement, { line: number; placeholder?: string }>()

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
      let loader: t.Node | undefined = args[0]
      let placeholder: string | undefined
      if (t.isObjectExpression(loader)) {
        const options = loader
        loader = undefined
        let valid = true
        const seen = new Set<string>()
        for (const prop of options.properties) {
          const key = t.isObjectProperty(prop) && !prop.computed && (t.isIdentifier(prop.key) ? prop.key.name : t.isStringLiteral(prop.key) ? prop.key.value : undefined)
          if (!key || seen.has(key) || key !== 'loader' && key !== 'loadingComponent' || !t.isObjectProperty(prop)) {
            valid = false
            break
          }
          seen.add(key)
          if (key === 'loader') loader = prop.value
          else if (t.isIdentifier(prop.value)) {
            const binding = path.scope.getBinding(prop.value.name)?.path
            if (binding?.isImportDefaultSpecifier() && binding.parentPath.isImportDeclaration() &&
              binding.parentPath.node.importKind !== 'type' && /^(?:\.{1,2}|[@~])\/.*\.vue$/.test(binding.parentPath.node.source.value)) {
              placeholder = binding.parentPath.node.source.value
            }
          }
        }
        if (!valid || seen.has('loadingComponent') && !placeholder) loader = undefined
      }
      const body = t.isArrowFunctionExpression(loader) && !loader.async && loader.params.length === 0 ? loader.body : undefined
      const source = t.isImportExpression(body) && !body.options ? body.source :
        t.isCallExpression(body) && t.isImport(body.callee) && body.arguments.length === 1 ? body.arguments[0] : undefined
      if (!declarator.isVariableDeclarator() || declarator.node.init !== path.node || !t.isIdentifier(declarator.node.id) ||
        !statement?.isVariableDeclaration({ kind: 'const' }) || statement.node.declarations.length !== 1 ||
        !statement.parentPath.isProgram() || args.length !== 1 || !t.isStringLiteral(source) ||
        !/^(?:\.{1,2}|[@~])\/.*\.vue$/.test(source.value)) {
        throw new NativeFunctionCodegenError(path.node.loc?.start.line,
          '原生 defineAsyncComponent 仅能静态注册本地 Vue 组件；请使用静态 loader，可选 loadingComponent 必须是本地 .vue 默认导入，不支持其他选项', filename)
      }
      const local = t.identifier(declarator.node.id.name)
      const lowered = t.inherits(t.importDeclaration([t.importDefaultSpecifier(local)], source), statement.node)
      nativeAsyncLoaders.set(lowered, { line: path.node.loc?.start.line ?? 1, ...(placeholder && { placeholder }) })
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
