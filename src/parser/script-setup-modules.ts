import * as t from '@babel/types'
import { traverseAST } from '@/utils/index.js'
import { getVueCallName } from './script-binding-utils.js'

export type SetupModuleBinding = {
  source: string; line: number; local?: string; imported?: string; importer?: string; validateOnly?: true; templateLine?: number
}
export type SetupModuleImports = { identifier: string; bindings: SetupModuleBinding[] }
export type SkipSetupModuleImport = (source: string, imported: string) => boolean
export const composableImportOrigins = new WeakMap<t.ImportDeclaration, string>()

export function isSetupUtilityImport(source: string): boolean {
  return !/^(?:vue(?:$|\/)|@vue\/|vue-router$|@dcloudio\/uni-app$|fuckmp(?:$|\/))/.test(source) &&
    !/\.(?:vue|wxss|css|scss|sass|less|styl|stylus|wxs)$/.test(source)
}

export function lowerSetupModuleImports(ast: t.File, skip: SkipSetupModuleImport,
  templateImports?: ReadonlyMap<string, number>): SetupModuleImports | undefined {
  let result: SetupModuleImports | undefined
  traverseAST(ast, {
    Program(program) {
      program.scope.crawl()
      const identifier = program.scope.generateUidIdentifier('fmpSetupModules')
      const bindings: SetupModuleBinding[] = []
      for (const declaration of program.get('body')) {
        if (!declaration.isImportDeclaration() || declaration.node.importKind === 'type') continue
        const { source: { value: source }, loc } = declaration.node
        if (!isSetupUtilityImport(source)) continue
        const importer = composableImportOrigins.get(declaration.node)
        const line = loc?.start.line ?? 1
        if (declaration.node.specifiers.length === 0) bindings.push({ source, line })
        for (const { node } of declaration.get('specifiers')) {
          if (t.isImportSpecifier(node) && node.importKind === 'type') continue
          const imported = t.isImportDefaultSpecifier(node) ? 'default' : t.isImportSpecifier(node)
            ? (t.isIdentifier(node.imported) ? node.imported.name : node.imported.value) : undefined
          const local = node.local.name
          const templateLine = templateImports?.get(local)
          const references = program.scope.getBinding(local)?.referencePaths.filter(path =>
            path.isReferencedIdentifier() && !path.parentPath.isExportSpecifier() &&
            !path.findParent(parent => parent.isTSType()) &&
            !(path.parentPath.isCallExpression() && path.parentPath.node.arguments[0] === path.node &&
              ['provide', 'inject'].includes(getVueCallName(path.parentPath.node, path.scope) ?? ''))) ?? []
          if (!references.length && templateLine === undefined) {
            if (source.endsWith('.json') && imported !== undefined && imported !== 'default') {
              bindings.push({ source, line, imported, validateOnly: true })
            }
            continue
          }
          if (!importer && skip(source, imported ?? '*')) continue
          bindings.push({ source, line, local, ...(imported !== undefined && { imported }), ...(importer && { importer }),
            ...(templateLine !== undefined && { templateLine }) })
          for (const path of references) {
            const value = t.memberExpression(t.cloneNode(identifier), t.stringLiteral(local), true)
            const parent = path.parentPath!
            const unbound = parent.isCallExpression({ callee: path.node }) ||
              parent.isOptionalCallExpression({ callee: path.node }) || parent.isTaggedTemplateExpression({ tag: path.node })
            path.replaceWith(unbound ? t.sequenceExpression([t.numericLiteral(0), value]) : value)
          }
        }
      }
      if (bindings.length) result = { identifier: identifier.name, bindings }
      program.stop()
    }
  })
  return result
}
