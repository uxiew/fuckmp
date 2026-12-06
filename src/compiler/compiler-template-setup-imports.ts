import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import type { ParseResult } from '@/types/index.js'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { isSetupUtilityImport, type SkipSetupModuleImport } from '@/parser/script-setup-modules.js'
import { parseScript, traverseAST } from '@/utils/index.js'
import { isWxmlExpression } from '@/transformer/wxml-expression-utils.js'

export function collectTemplateSetupImports(parsed: ParseResult, skip?: SkipSetupModuleImport): Map<string, number> {
  const { template, scriptSetup } = parsed.descriptor
  const imports = new Map<string, number>()
  if (!template?.ast || !scriptSetup) return imports
  const names = new Set<string>()
  const wxsModules = new Set(parsed.wxsDeclarations?.flatMap(({ name }) => name ? [name] : []))
  for (const node of parseScript(scriptSetup.content).program.body) {
    if (!t.isImportDeclaration(node) || node.importKind === 'type') continue
    if (node.source.value.endsWith('.wxs')) {
      for (const specifier of node.specifiers) wxsModules.add(specifier.local.name)
    }
    if (!isSetupUtilityImport(node.source.value)) continue
    for (const specifier of node.specifiers) {
      if (t.isImportSpecifier(specifier) && specifier.importKind === 'type') continue
      const name = t.isImportSpecifier(specifier)
        ? (t.isIdentifier(specifier.imported) ? specifier.imported.name : specifier.imported.value)
        : t.isImportDefaultSpecifier(specifier) ? 'default' : '*'
      if (!skip?.(node.source.value, name)) names.add(specifier.local.name)
    }
  }
  if (names.size) visit(template.ast, new Set())
  return imports

  function visit(node: VueTemplateNode, locals: ReadonlySet<string>, inLoop = false): void {
    if (node.type === 5) inspect(node.content.loc.source, node.content.loc.start.line, locals)
    if (node.type !== 0 && node.type !== 1) return
    const scoped = new Set(locals)
    if (node.type === 1) {
      const loop = node.props.find(prop => prop.type === 7 && prop.name === 'for')
      inLoop ||= Boolean(loop)
      const args = loop?.type === 7 ? loop.forParseResult : undefined
      inspect(args?.source.loc.source, args?.source.loc.start.line, locals)
      for (const alias of [args?.value, args?.key, args?.index]) bind(alias?.loc.source, scoped)
      for (const prop of node.props) {
        if (prop.type !== 7 || prop.name === 'for' || prop.name === 'slot') continue
        const exp = prop.exp
        const arg = prop.arg
        const directive = ['bind', 'on'].includes(prop.name) && !(arg?.type === 4 && arg.isStatic) ? 'unsupported' : prop.name
        inspect(exp?.type === 4 ? exp.content : exp?.loc.source, exp?.loc.start.line,
          prop.name === 'if' ? locals : scoped, directive, prop.modifiers.map(modifier => modifier.content), inLoop)
        if (arg?.type === 4 && !arg.isStatic) inspect(arg.content, arg.loc.start.line, scoped, 'dynamic-argument')
      }
      const slot = node.props.find(prop => prop.type === 7 && prop.name === 'slot')
      if (slot?.type === 7) bind(slot.exp?.loc.source, scoped)
    }
    for (const child of node.children) visit(child, scoped, inLoop)
  }

  function inspect(source: string | undefined, line: number | undefined, locals: ReadonlySet<string>,
    directive?: string, modifiers: string[] = [], inLoop = false): void {
    if (!source || line === undefined) return
    const expression = readExpression(source)
    if (!expression) return
    const startLine = line
    const event = directive === 'on'
    const reads = new Map<string, number>()
    if (event) rejectImport(expression)
    traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
      'CallExpression|OptionalCallExpression'(path) {
        const call = path.node
        if (!t.isCallExpression(call) && !t.isOptionalCallExpression(call)) return
        rejectImport(call.callee, name => path.scope.hasBinding(name))
      },
      ReferencedIdentifier(path) {
        const { name, loc } = path.node
        if (!names.has(name) || locals.has(name) || path.scope.hasBinding(name) || path.findParent(parent => parent.isTSType())) return
        if (!reads.has(name)) reads.set(name, startLine + (loc?.start.line ?? 1) - 1)
      }
    })
    if (reads.size) {
      const native = event
        ? t.isCallExpression(expression) && t.isIdentifier(expression.callee) &&
          expression.arguments.every(arg => isWxmlExpression(arg) && !/\$event\b/.test(source.slice(arg.start ?? 0, arg.end ?? 0))) &&
          modifiers.every(modifier => ['stop', 'capture', 'prevent'].includes(modifier) || modifier === 'once' && !inLoop)
        : (directive === undefined || ['if', 'else-if', 'show', 'bind', 'html'].includes(directive)) &&
          isWxmlExpression(expression, wxsModules)
      for (const [name, readLine] of reads) {
        if (!native) throw new NativeFunctionCodegenError(readLine,
          `原生模板无法在此处读取导入值 ${name}；请在 <script setup> 中先计算结果，或移到本地事件处理函数中`, parsed.filename)
        if (!imports.has(name)) imports.set(name, readLine)
      }
    }

    function rejectImport(callee: t.Node, isShadowed?: (name: string) => boolean): void {
      while (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) callee = callee.object
      if (!t.isIdentifier(callee) || !names.has(callee.name) || locals.has(callee.name) || isShadowed?.(callee.name)) return
      const message = event
        ? `原生模板事件不能直接绑定导入的工具函数 ${callee.name}；请在 <script setup> 中定义本地事件处理函数，在其中调用该导入，再绑定本地函数`
        : `原生模板不能调用导入的工具函数 ${callee.name}；请在 <script setup> 的 computed 中调用，再在模板中读取结果`
      throw new NativeFunctionCodegenError(startLine + (callee.loc?.start.line ?? 1) - 1, message, parsed.filename)
    }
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
