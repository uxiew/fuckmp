import * as t from '@babel/types'
import { parseScript, traverseAST } from '@/utils/index.js'

export const isVueSetupDependency = (request: string): boolean => /^(?:vue(?:$|\/)|@vue\/)/.test(request)

export function separateMixedSetupExports(source: string): { plain: string[]; composables: Set<string> } | undefined {
  const ast = parseScript(source)
  if (ast.program.body.some(statement =>
    t.isExportAllDeclaration(statement) ||
    t.isImportDeclaration(statement) && isVueSetupDependency(statement.source.value) && !statement.specifiers.length)) return

  const plain: string[] = []
  const composables = new Set<string>()
  traverseAST(ast, {
    Program(program) {
      for (const statement of program.node.body) {
        if (t.isExportDefaultDeclaration(statement)) {
          const declaration = statement.declaration
          add('default', t.isIdentifier(declaration) ? declaration.name :
            t.isFunctionDeclaration(declaration) ? declaration.id?.name : undefined)
        } else if (t.isExportNamedDeclaration(statement) && statement.exportKind !== 'type') {
          const { declaration } = statement
          if (t.isFunctionDeclaration(declaration) || t.isVariableDeclaration(declaration)) {
            for (const name of Object.keys(t.getOuterBindingIdentifiers(declaration))) add(name, name)
          } else if (t.isClassDeclaration(declaration) && declaration.id) plain.push(declaration.id.name)
          else if (t.isTSEnumDeclaration(declaration)) plain.push(declaration.id.name)
          for (const specifier of statement.specifiers) {
            if (t.isExportSpecifier(specifier) && specifier.exportKind === 'type') continue
            const name = t.isIdentifier(specifier.exported) ? specifier.exported.name : specifier.exported.value
            add(name, !statement.source && t.isExportSpecifier(specifier) ? specifier.local.name : undefined)
          }
        }
      }
      program.stop()

      function add(name: string, local: string | undefined) {
        const path = local && program.scope.getBinding(local)?.path
        const initializer = path && path.isVariableDeclarator() ? path.node.init : undefined
        if (local && /^use[A-Z]/.test(local) &&
          (path && path.isFunctionDeclaration() || t.isArrowFunctionExpression(initializer) || t.isFunctionExpression(initializer))) {
          composables.add(name)
        } else plain.push(name)
      }
    }
  })
  return plain.length && composables.size ? { plain, composables } : undefined
}
