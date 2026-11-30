import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import type { CompositionApiWarning } from './script-composition-api-utils.js'

const browserApis = new Map([
  ['fetch', 'wx.request'],
  ['localStorage', 'wx.getStorageSync / wx.setStorageSync']
])

export function lowerPlatformBoundaries(ast: t.File, filename: string): CompositionApiWarning[] {
  const warnings: CompositionApiWarning[] = []
  const warn = (api: string, message: string, node: t.Node) => warnings.push({ api, message, line: node.loc?.start.line })
  const routerCalls: Array<() => void> = []

  traverseAST(ast, {
    ReferencedIdentifier(path) {
      const name = path.node.name
      const replacement = browserApis.get(name)
      if (replacement && !path.scope.getBinding(name)) {
        warn(name, `微信小程序不提供浏览器 ${name}，请改用 ${replacement}`, path.node)
      }
    },
    CallExpression(path) {
      const callee = path.get('callee')
      if (!callee.isIdentifier()) return
      const binding = path.scope.getBinding(callee.node.name)?.path
      if (!binding?.isImportSpecifier() || !t.isIdentifier(binding.node.imported, { name: 'useRouter' }) ||
        !binding.parentPath.isImportDeclaration() || binding.parentPath.node.source.value !== 'vue-router') return

      const declaration = path.parentPath
      const unsupported = (node: t.Node) => new Error(
        `${filename}:${node.loc?.start.line ?? 1}: useRouter 仅支持将 router.push('/pages/...')、router.replace('/pages/...') 和 router.back() 直接映射为微信导航调用`
      )
      if (!declaration.isVariableDeclarator() || declaration.node.init !== path.node || !t.isIdentifier(declaration.node.id) ||
        !declaration.parentPath.parentPath?.isProgram() || path.node.arguments.length !== 0) throw unsupported(path.node)
      const router = declaration.scope.getBinding(declaration.node.id.name)
      if (!router || !router.constant) throw unsupported(declaration.node)
      for (const reference of router.referencePaths) {
        const member = reference.parentPath
        const call = member?.parentPath
        if (!member?.isMemberExpression() || member.node.object !== reference.node || member.node.computed ||
          !t.isIdentifier(member.node.property) || !call?.isCallExpression() || call.node.callee !== member.node ||
          !call.parentPath.isExpressionStatement() || call.parentPath.parentPath?.isProgram()) throw unsupported(reference.node)
        const method = member.node.property.name
        const args = call.node.arguments
        const wxMethod = method === 'push' ? 'navigateTo' : method === 'replace' ? 'redirectTo' : method === 'back' ? 'navigateBack' : undefined
        if (!wxMethod || (method === 'back' ? args.length !== 0 : args.length !== 1 ||
          !t.isStringLiteral(args[0]) || !/^\/(?!\/)/.test(args[0].value))) throw unsupported(call.node)
        const options = method === 'back' ? [] : [t.objectExpression([t.objectProperty(t.identifier('url'), args[0] as t.StringLiteral)])]
        routerCalls.push(() => call.replaceWith(t.callExpression(t.memberExpression(t.identifier('wx'), t.identifier(wxMethod)), options)))
      }
      warn('useRouter', '静态路由调用已映射为微信导航；不提供 Vue Router 守卫、命名路由或 Promise 语义', path.node)
      routerCalls.push(() => declaration.remove())
    }
  })
  routerCalls.forEach(lower => lower())
  return warnings
}
