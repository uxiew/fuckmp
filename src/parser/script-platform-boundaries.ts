import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { NativeFunctionCodegenError } from './native-function-codegen.js'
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
      const unsupported = (node: t.Node) => new NativeFunctionCodegenError(
        node.loc?.start.line,
        'useRouter 仅支持 push / replace 的绝对路径或 { path, query }，以及无参数的 back()',
        filename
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
          !call.getFunctionParent()) throw unsupported(reference.node)
        const method = member.node.property.name
        const args = call.node.arguments
        const wxMethod = method === 'push' ? 'navigateTo' : method === 'replace' ? 'redirectTo' : method === 'back' ? 'navigateBack' : undefined
        const url = args.length === 1 ? routeUrl(args[0]) : undefined
        if (!wxMethod || (method === 'back' ? args.length !== 0 : !url)) throw unsupported(call.node)
        const props = url ? [t.objectProperty(t.identifier('url'), url)] : []
        const callee = t.memberExpression(t.identifier('wx'), t.identifier(wxMethod))
        const awaited = call.parentPath.isAwaitExpression()
        const resolve = call.scope.generateUidIdentifier('navigateResolve')
        const reject = call.scope.generateUidIdentifier('navigateReject')
        routerCalls.push(() => call.replaceWith(awaited
          ? t.newExpression(t.identifier('Promise'), [t.arrowFunctionExpression(
            [resolve, reject],
            t.callExpression(callee, [t.objectExpression([
              ...props,
              t.objectProperty(t.identifier('success'), t.cloneNode(resolve)),
              t.objectProperty(t.identifier('fail'), t.cloneNode(reject))
            ])])
          )])
          : t.callExpression(callee, url ? [t.objectExpression(props)] : [])))
      }
      warn('useRouter', '路由调用已映射为微信导航；不提供 Vue Router 守卫、命名路由或导航结果语义', path.node)
      routerCalls.push(() => declaration.remove())
    }
  })
  routerCalls.forEach(lower => lower())
  return warnings
}

function routeUrl(arg: t.Node | undefined): t.Expression | undefined {
  const absolutePath = (node: t.Node | undefined): node is t.StringLiteral =>
    t.isStringLiteral(node) && /^\/(?!\/)/.test(node.value)
  const absoluteTemplate = (node: t.Node | undefined): node is t.TemplateLiteral =>
    t.isTemplateLiteral(node) && /^\/(?!\/)/.test(node.quasis[0]?.value.cooked ?? '')
  if (absolutePath(arg) || absoluteTemplate(arg)) return arg
  let path: t.Expression | undefined
  let query: t.Expression | undefined
  for (const prop of t.isObjectExpression(arg) ? arg.properties : []) {
    if (!t.isObjectProperty(prop) || prop.computed || !t.isExpression(prop.value)) return
    const name = t.isIdentifier(prop.key) ? prop.key.name : t.isStringLiteral(prop.key) ? prop.key.value : ''
    if (name === 'path' && !path && (!t.isStringLiteral(prop.value) || absolutePath(prop.value))) path = prop.value
    else if (name === 'query' && !query) query = prop.value
    else return
  }
  if (!path) return
  if (!query) return path
  return t.callExpression(parseExpression(`(path, query) => {
    const hashIndex = path.indexOf('#');
    const base = hashIndex < 0 ? path : path.slice(0, hashIndex);
    const hash = hashIndex < 0 ? '' : path.slice(hashIndex);
    const queryIndex = base.indexOf('?');
    const queryEntries = Object.entries(query ?? {}).filter(([, value]) => value !== undefined);
    const encodePair = ([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(value);
    if (!queryEntries.some(([, value]) => value === null || Array.isArray(value))) {
      if (!queryEntries.length) return path;
      const separator = queryIndex < 0 ? '?' : /[?&]$/.test(base) ? '' : '&';
      return base + separator + queryEntries.map(encodePair).join('&') + hash;
    }
    const entries = Object.create(null);
    const decode = value => {
      const text = value.replace(/[+]/g, ' ');
      try { return decodeURIComponent(text); } catch { return text; }
    };
    if (queryIndex >= 0) {
      for (const part of base.slice(queryIndex + 1).split('&')) {
        if (!part) continue;
        const separator = part.indexOf('=');
        const key = decode(separator < 0 ? part : part.slice(0, separator));
        const value = separator < 0 ? null : decode(part.slice(separator + 1));
        entries[key] = Object.prototype.hasOwnProperty.call(entries, key)
          ? [].concat(entries[key], value) : value;
      }
    }
    const scalar = value => value === null ? null : String(value);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined) delete entries[key];
      else entries[key] = Array.isArray(value)
        ? value.filter(item => item !== undefined).map(scalar)
        : scalar(value);
    }
    const plain = Object.entries(entries).filter(([key, value]) =>
      key !== '__fmpRouteQuery' && value !== null && !Array.isArray(value));
    return (queryIndex < 0 ? base : base.slice(0, queryIndex)) +
      '?' + [...plain.map(encodePair), '__fmpRouteQuery=' + encodeURIComponent(JSON.stringify(entries))].join('&') + hash;
  }`), [path, query])
}
