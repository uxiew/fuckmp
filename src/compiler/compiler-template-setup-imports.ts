import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import type { ParseResult } from '@/types/index.js'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { isSetupUtilityImport } from '@/parser/script-setup-modules.js'
import { parseScript, traverseAST } from '@/utils/index.js'

export function validateTemplateSetupImports(parsed: ParseResult): void {
  const { template, scriptSetup } = parsed.descriptor
  if (!template?.ast || !scriptSetup || !template.content.includes('(')) return
  const names = new Set<string>()
  for (const node of parseScript(scriptSetup.content).program.body) {
    if (!t.isImportDeclaration(node) || node.importKind === 'type' || !isSetupUtilityImport(node.source.value)) continue
    for (const specifier of node.specifiers) {
      if (!t.isImportSpecifier(specifier) || specifier.importKind !== 'type') names.add(specifier.local.name)
    }
  }
  if (names.size) visit(template.ast, new Set())

  function visit(node: VueTemplateNode, locals: ReadonlySet<string>): void {
    if (node.type === 5) inspect(node.content.loc.source, node.content.loc.start.line, locals)
    if (node.type !== 0 && node.type !== 1) return
    const scoped = new Set(locals)
    if (node.type === 1) {
      const loop = node.props.find(prop => prop.type === 7 && prop.name === 'for')
      const args = loop?.type === 7 ? loop.forParseResult : undefined
      inspect(args?.source.loc.source, args?.source.loc.start.line, locals)
      for (const alias of [args?.value, args?.key, args?.index]) bind(alias?.loc.source, scoped)
      for (const prop of node.props) {
        if (prop.type !== 7 || prop.name === 'for' || prop.name === 'slot') continue
        const exp = prop.exp
        if (prop.name !== 'on') inspect(exp?.type === 4 ? exp.content : exp?.loc.source, exp?.loc.start.line, prop.name === 'if' ? locals : scoped)
        const arg = prop.arg
        if (arg?.type === 4 && !arg.isStatic) inspect(arg.content, arg.loc.start.line, scoped)
      }
      const slot = node.props.find(prop => prop.type === 7 && prop.name === 'slot')
      if (slot?.type === 7) bind(slot.exp?.loc.source, scoped)
    }
    for (const child of node.children) visit(child, scoped)
  }

  function inspect(source: string | undefined, line: number | undefined, locals: ReadonlySet<string>): void {
    if (!source || !source.includes('(') || line === undefined) return
    const expression = readExpression(source)
    if (!expression) return
    traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
      'CallExpression|OptionalCallExpression'(path) {
        const call = path.node
        if (!t.isCallExpression(call) && !t.isOptionalCallExpression(call)) return
        let callee = call.callee
        while (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) callee = callee.object
        if (!t.isIdentifier(callee) || !names.has(callee.name) || locals.has(callee.name) || path.scope.hasBinding(callee.name)) return
        throw new NativeFunctionCodegenError(line + (callee.loc?.start.line ?? 1) - 1,
          `原生模板不能调用导入的工具函数 ${callee.name}；请在 <script setup> 的 computed 中调用，再在模板中读取结果`, parsed.filename)
      }
    })
  }
}

function readExpression(source: string): t.Expression | undefined {
  try { return parseExpression(source, { plugins: ['typescript'] }) } catch { return undefined }
}

function bind(source: string | undefined, locals: Set<string>): void {
  if (!source) return
  const expression = readExpression(`(${source}) => 0`)
  if (t.isArrowFunctionExpression(expression)) {
    for (const param of expression.params) Object.keys(t.getBindingIdentifiers(param)).forEach(name => locals.add(name))
  }
}
