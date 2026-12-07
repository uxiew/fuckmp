import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { compileStyleAsync } from '@vue/compiler-sfc'
import { createHash } from 'node:crypto'
import { NativeFunctionCodegenError } from '@/parser/native-function-codegen.js'
import { getVueImportName } from '@/parser/script-binding-utils.js'
import type { VueTemplateNode } from '@/parser/vue-template-ast.js'
import { lowerSfcCssBindings } from '@/transformer/sfc-css-bindings.js'
import type { ParseResult, TransformContext } from '@/types/index.js'
import { parseScript, traverseAST } from '@/utils/index.js'
import { applySourceEdits, type SourceEdit } from './compiler-source-edits.js'
import { createVueStyleParseOptions, type CompilerStylePipelineDependencies } from './compiler-style-utils.js'

type CssModules = Map<string, Record<string, string>>

export async function prepareCssModules(parsed: ParseResult, context: TransformContext,
  { styleParser }: CompilerStylePipelineDependencies, sourcemap: boolean) {
  const modules: CssModules = new Map()
  const styles = new Map<number, Awaited<ReturnType<typeof styleParser.parseStyle>>>()
  for (const [index, block] of (parsed.descriptor.styles ?? []).entries()) {
    if (!Object.hasOwn(block.attrs, 'module')) continue
    const name = typeof block.module === 'string' && block.module ? block.module : '$style'
    const style = parsed.styles[index]!
    const css = await styleParser.parseStyle(style.content, style.lang, parsed.filename,
      createVueStyleParseOptions(style, parsed.filename, sourcemap))
    const id = createHash('sha256').update(parsed.filename + '\0' + name).digest('hex').slice(0, 12)
    const result = await compileStyleAsync({
      filename: parsed.filename, id, source: lowerSfcCssBindings(css.css, context), modules: true,
      modulesOptions: { generateScopedName: local => /^[\w-]+$/.test(local)
        ? `fmp-${id}-${local}`
        : `fmp-${id}--${Buffer.from(local).toString('hex')}` }
    })
    if (result.errors.length) {
      const error = result.errors[0]
      const line = typeof error === 'object' && error && 'line' in error && typeof error.line === 'number' ? error.line : 1
      throw new NativeFunctionCodegenError(block.loc.start.line + line - 1, `CSS module 编译失败: ${String(error)}`, parsed.filename)
    }
    modules.set(name, { ...modules.get(name), ...result.modules })
    styles.set(index, { ...css, css: result.code })
  }
  return { modules, styles }
}

export function lowerCssModuleScript(parsed: ParseResult, source: string, modules: CssModules): string {
  if (!modules.size && !source.includes('useCssModule')) return source
  const edits: SourceEdit[] = []
  const start = (parsed.descriptor.scriptSetup ?? parsed.descriptor.script)?.loc.start.line ?? 1
  traverseAST(parseScript(source), {
    CallExpression(path) {
      const { callee, arguments: args } = path.node
      const imported = (name: string) => getVueImportName(path.scope.getBinding(name)?.path)
      const isHelper = t.isIdentifier(callee)
        ? imported(callee.name) === 'useCssModule'
        : t.isMemberExpression(callee) && t.isIdentifier(callee.object) && imported(callee.object.name) === '*' &&
          (callee.computed ? t.isStringLiteral(callee.property, { value: 'useCssModule' })
            : t.isIdentifier(callee.property, { name: 'useCssModule' }))
      if (!isHelper) return
      if (args.length > 1 || (args.length === 1 && !t.isStringLiteral(args[0]))) {
        throw new NativeFunctionCodegenError(start + (path.node.loc?.start.line ?? 1) - 1,
          'useCssModule 需要静态模块名，例如 useCssModule() 或 useCssModule("theme")', parsed.filename)
      }
      const name = t.isStringLiteral(args[0]) ? args[0].value : '$style'
      edits.push({ start: path.node.start!, end: path.node.end!, value: `(${JSON.stringify(modules.get(name) ?? {})})` })
      path.skip()
    }
  })
  return applySourceEdits(source, edits)
}

export function cssModuleTemplateEdits(parsed: ParseResult, modules: CssModules, bindings: ReadonlySet<string>): SourceEdit[] {
  const template = parsed.descriptor.template
  const edits: SourceEdit[] = []
  if (!template?.ast || !modules.size) return edits
  const offset = template.loc.start.offset
  walk(template.ast, bindings)
  return edits

  function walk(node: VueTemplateNode, locals: ReadonlySet<string>) {
    if (node.type === 5) inspect(node.content, locals)
    if (node.type !== 0 && node.type !== 1) return
    const scoped = new Set(locals)
    if (node.type === 1) {
      const loop = node.props.find(prop => prop.type === 7 && prop.name === 'for')
      const args = loop?.type === 7 ? loop.forParseResult : undefined
      inspect(args?.source, locals)
      for (const arg of [args?.value, args?.key, args?.index]) bind(arg?.loc.source, scoped)
      for (const prop of node.props) {
        if (prop.type !== 7 || prop.name === 'for' || prop.name === 'slot') continue
        if (prop.arg?.type === 4 && !prop.arg.isStatic) inspect(prop.arg, scoped)
        inspect(prop.exp, prop.name === 'if' ? locals : scoped,
          prop.exp && template!.content[prop.exp.loc.start.offset - offset - 1])
      }
      const slot = node.props.find(prop => prop.type === 7 && prop.name === 'slot')
      if (slot?.type === 7) bind(slot.exp?.loc.source, scoped)
    }
    for (const child of node.children) walk(child, scoped)
  }

  function inspect(exp: { loc: { source: string; start: { offset: number; line: number } } } | undefined,
    locals: ReadonlySet<string>, attributeQuote?: string) {
    if (!exp) return
    let expression: t.Expression
    try { expression = parseExpression(exp.loc.source, { plugins: ['typescript'] }) } catch { return }
    const quote = attributeQuote === "'" ? '"' : "'"
    traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
      'MemberExpression|OptionalMemberExpression'(path) {
        const member = path.node
        if (!t.isMemberExpression(member) && !t.isOptionalMemberExpression(member)) return
        const { object, property, computed } = member
        if (!t.isIdentifier(object) || locals.has(object.name) || path.scope.hasBinding(object.name)) return
        const mapping = modules.get(object.name)
        if (!mapping) return
        const key = !computed && t.isIdentifier(property) ? property.name
          : t.isStringLiteral(property) || t.isNumericLiteral(property) ? String(property.value) : undefined
        if (key === undefined) {
          throw new NativeFunctionCodegenError(exp.loc.start.line + (member.loc?.start.line ?? 1) - 1,
            `模板不能动态查找 CSS module ${object.name}；请改用静态类名，或在 <script setup> 中通过 useCssModule 计算`, parsed.filename)
        }
        const value = Object.hasOwn(mapping, key) ? mapping[key]! : ''
        edits.push({ start: exp.loc.start.offset - offset + member.start!, end: exp.loc.start.offset - offset + member.end!,
          value: quote + value.replaceAll('\\', '\\\\').replaceAll(quote, '\\' + quote) + quote })
        path.skip()
      }
    })
  }
}

function bind(source: string | undefined, names: Set<string>) {
  if (!source) return
  try {
    const fn = parseExpression(`(${source}) => 0`, { plugins: ['typescript'] })
    if (t.isArrowFunctionExpression(fn)) for (const param of fn.params) {
      for (const name of Object.keys(t.getBindingIdentifiers(param))) names.add(name)
    }
  } catch { /* The template parser reports invalid bindings. */ }
}
