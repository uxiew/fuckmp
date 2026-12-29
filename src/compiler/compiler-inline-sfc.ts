import { parse, parseExpression } from '@babel/parser'
import type { Node } from '@babel/types'
import { compileTemplate } from '@vue/compiler-sfc'
import postcss from 'postcss'
import { createHash } from 'node:crypto'
import type { VueTemplateElement, VueTemplateNode } from '@/parser/vue-template-ast.js'
import type { ParseResult, TransformContext, TransformProp } from '@/types/index.js'
import { inlineSfcCallIssue, inlineTemplateIssue, normalizeInlineSfcTag, type InlineSfc } from '@/transformer/sfc-inline.js'
import type { NamedWxs } from './compiler-wxs.js'
import { nativeChangeModelTags } from '@/transformer/vue-template-node-basic-utils.js'
import { generateStyleScopeId } from '@/transformer/style-transformer-utils.js'
import { transformVueStyleBlocks, type CompilerStylePipelineDependencies, type CompilerStylePipelineOptions } from './compiler-style-utils.js'

export type InlineIssue = { file: string; line: number; reason: string }
export type SfcCandidate = {
  mode: string | undefined
  definition?: InlineSfc
  emits?: readonly string[]
  issue?: InlineIssue
  fallbackSlots?: ReadonlySet<string>
  generic?: boolean
}
type ReportInlineIssue = (line: number, reason: string) => undefined

export async function analyzeInlineSfc(
  input: ParseResult, context: TransformContext, dependencies: CompilerStylePipelineDependencies, options: CompilerStylePipelineOptions,
  packageAssets: boolean, nestedComponents: ReadonlyMap<string, InlineSfc>, wxs: readonly NamedWxs[], report: ReportInlineIssue
): Promise<InlineSfc | undefined> {
  const { descriptor, filename } = input
  const sourcePath = context.sourcePath ?? filename
  if (!descriptor.template) return report(1, 'missing template')
  const template = descriptor.template
  const start = template.loc.start.line
  if (template.src || template.lang) return report(start, 'template src or lang')
  const styleBlock = descriptor.styles.find(style => style.src || style.module || !style.scoped)
  if (styleBlock) return report(styleBlock.loc.start.line, 'style src, CSS module or unscoped style')
  if (Object.values(context.props).some(prop => typeof prop === 'function' ||
    prop.default != null && !['string', 'boolean', 'number'].includes(typeof prop.default))) {
    return report(descriptor.scriptSetup?.loc.start.line ?? start, 'non-primitive prop default')
  }
  const { ast, errors } = compileTemplate({
    id: filename, filename, source: descriptor.template.content,
    compilerOptions: { mode: 'module', isCustomElement: tag => nativeChangeModelTags.has(tag), hoistStatic: false }
  })
  const children = ast?.children.filter(child => child.type !== 3 && (child.type !== 2 || child.content.trim()))
  const root = children?.[0]
  const error = errors[0]
  if (error) return typeof error === 'string' ? report(start, error) : report(start + (error.loc?.start.line ?? 1) - 1, error.message)
  if (children?.length !== 1 || root?.type !== 1 || root.tag === 'slot' || root.tag === 'block') {
    const reason = root?.type === 11 ? 'v-for' : root?.type === 9 ? 'root v-if' : 'template requires one element root other than <slot> or <block>'
    return report(start + (root?.loc.start.line ?? 1) - 1, reason)
  }
  const definition: InlineSfc = {
    filename,
    root,
    scope: descriptor.styles.length ? `fmp-sfc-${createHash('sha256').update(sourcePath).digest('hex').slice(0, 12)}` : '',
    css: [],
    props: new Map(Object.entries(context.props).flatMap(([name, prop]) => typeof prop === 'function' ? [] : [[name, prop]])),
    aliases: context.propAliases ?? new Map(),
    namespaces: context.propNamespaces ?? new Set(),
    children: nestedComponents,
    wxs
  }
  const issue = inlineTemplateIssue(definition)
  if (issue) return report(start + issue.line - 1, issue.reason)
  const source = descriptor.styles.map(style => style.content).join('\n')
  for (const style of descriptor.styles) {
    const unsupported = /v-bind\s*\(|:deep\b|:slotted\b|:global\b|::v-deep|>>>|\/deep\/|@[\w-]*/.exec(style.content) ??
      (!packageAssets ? /url\s*\(/.exec(style.content) : null)
    if (unsupported) return report(style.loc.start.line + style.content.slice(0, unsupported.index).split('\n').length - 1, unsupported[0])
  }
  if (source) {
    const marker = `.fmp-scope-${generateStyleScopeId(sourcePath)}`
    for (const style of await transformVueStyleBlocks(input.styles, context, dependencies, options)) {
      const css = postcss.parse(style.wxss)
      let supported = true
      css.walkRules(rule => {
        if (/(^|[\s>+~,])\*(?=$|[\s>+~,.#:[\]])/.test(rule.selector) ||
          !rule.selector.includes(marker)) supported = false
        rule.selector = rule.selector.replaceAll(marker, '.' + definition.scope)
      })
      if (!supported) return report(descriptor.styles[0]?.loc.start.line ?? start, 'unsupported scoped CSS selector')
      definition.css.push(css.toString())
    }
  }
  return definition
}

function componentCalls(caller: ParseResult, name: string): VueTemplateElement[] {
  const root = caller.descriptor.template?.ast
  const calls: VueTemplateElement[] = []
  const target = normalizeInlineSfcTag(name)
  if (root) visit(root)
  return calls
  function visit(node: VueTemplateNode): void {
    if (node.type === 1 && normalizeInlineSfcTag(node.tag) === target) calls.push(node)
    if (node.type === 0 || node.type === 1) node.children.forEach(visit)
  }
}

export function inlineCallerIssue(caller: ParseResult, name: string, definition: InlineSfc, importLine: number,
  dynamicCalls: readonly VueTemplateElement[] = []): InlineIssue | undefined {
  const calls = [...componentCalls(caller, name), ...dynamicCalls]
  if (calls.length === 0) return { file: caller.filename, line: importLine, reason: 'component is not used in the template' }
  for (const call of calls) {
    const issue = inlineSfcCallIssue(call, definition)
    if (issue) return { file: caller.filename, line: issue.line, reason: 'unsupported attribute or slot: ' + issue.reason }
  }
  return undefined
}

export function checkComponentStringProps(
  caller: ParseResult, name: string, props: ReadonlyMap<string, TransformProp>, report: (line: number, message: string) => void
): void {
  if (![...props.values()].some(prop => typeof prop !== 'function' && prop.stringLiterals?.length)) return
  for (const call of componentCalls(caller, name)) {
    for (const attr of call.props) {
      const key = attr.type === 6 ? attr.name : attr.name === 'bind' && attr.arg?.type === 4 && attr.arg.isStatic ? attr.arg.content : undefined
      if (!key) continue
      const prop = props.get(key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()))
      if (!prop || typeof prop === 'function' || !prop.stringLiterals?.length) continue
      let value = attr.type === 6 ? attr.value?.content : undefined
      if (attr.type === 7 && attr.exp) {
        try {
          const expression = parseExpression(attr.exp.loc.source)
          if (expression.type === 'StringLiteral') value = expression.value
        } catch {}
      }
      if (value !== undefined && !prop.stringLiterals.includes(value)) {
        report(attr.loc.start.line, `<${name}> ${key} 不支持 ${JSON.stringify(value)}；支持：${prop.stringLiterals.join(', ')}`)
      }
    }
  }
}

export function inlineScriptIssue({ filename: file, descriptor }: ParseResult): InlineIssue | undefined {
  if (descriptor.script) return { file, line: descriptor.script.loc.start.line, reason: 'regular <script>' }
  const setup = descriptor.scriptSetup
  if (!setup) return
  if (setup.src) return { file, line: setup.loc.start.line, reason: '<script setup src>' }
  const ast = parse(setup.content, { sourceType: 'module', plugins: ['typescript'] })
  const unsupported = ast.program.body.find(statement => !isSupported(statement))
  if (unsupported) {
    return { file, line: setup.loc.start.line + (unsupported.loc?.start.line ?? 1) - 1, reason: explain(unsupported) }
  }
  return undefined
  function explain(statement: Node): string {
    if (statement.type === 'ImportDeclaration') return 'script setup 不支持副作用导入或命名空间导入'
    if (statement.type === 'VariableDeclaration' && statement.kind !== 'const') return '内联组件的 props 绑定必须使用 const'
    const expressions = statement.type === 'ExpressionStatement' ? [statement.expression]
      : statement.type === 'VariableDeclaration' ? statement.declarations.map(({ init }) => init) : []
    for (const expression of expressions) {
      if (expression?.type !== 'CallExpression' || expression.callee.type !== 'Identifier') continue
      const name = expression.callee.name
      if (name === 'withDefaults' && !isPropMacro(expression)) return 'withDefaults 需要类型化的 defineProps 和字面量默认值，不能使用函数默认值'
      if (name === 'defineProps' && !isPropMacro(expression)) return 'defineProps 仅支持类型声明，不能传入运行时参数'
      if (isPropMacro(expression)) continue
      return `script setup 使用了 ${name}()，内联组件只支持 props 声明`
    }
    return 'script setup 包含逻辑层代码，内联组件只支持 props 声明'
  }
  function isSupported(statement: Node): boolean {
    if (statement.type === 'TSTypeAliasDeclaration' || statement.type === 'TSInterfaceDeclaration') return true
    if (statement.type === 'ImportDeclaration') {
      return statement.importKind === 'type' || statement.specifiers.length > 0 &&
        statement.specifiers.every(spec => spec.type !== 'ImportNamespaceSpecifier')
    }
    if (statement.type === 'ExpressionStatement') return isPropMacro(statement.expression) || isInlineDefineOptions(statement.expression)
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') return false
    return statement.declarations.every(({ init, id }) => {
      if (id.type === 'ObjectPattern' && id.properties.some(prop => prop.type !== 'ObjectProperty' ||
        prop.computed || prop.value.type !== 'Identifier' && (prop.value.type !== 'AssignmentPattern' ||
          prop.value.left.type !== 'Identifier' || !isLiteral(prop.value.right)))) return false
      return (id.type === 'Identifier' || id.type === 'ObjectPattern') && isPropMacro(init)
    })
  }
}

export function nativeInlineDependencyIssue(input: ParseResult, mode: string | undefined): InlineIssue {
  const { filename: file, descriptor } = input
  const line = descriptor.template?.loc.start.line ?? 1
  if (mode === 'native') return { file, line, reason: '模板显式设置了 fmp-mode="native"' }
  try {
    const issue = inlineScriptIssue(input)
    if (issue) return issue
  } catch {}
  return { file, line, reason: '本地组件未设置 fmp-mode="inline"' }
}

function isInlineDefineOptions(init: Node | null | undefined): boolean {
  if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier' || init.callee.name !== 'defineOptions') {
    return false
  }
  const [arg] = init.arguments
  return init.arguments.length === 1 && arg?.type === 'ObjectExpression' && arg.properties.length > 0 &&
    arg.properties.every(prop =>
      prop.type === 'ObjectProperty' &&
      !prop.computed &&
      ((prop.key.type === 'Identifier' && prop.key.name === 'name') ||
        (prop.key.type === 'StringLiteral' && prop.key.value === 'name')) &&
      prop.value.type === 'StringLiteral' &&
      prop.value.value.trim() !== ''
    )
}

function isPropMacro(init: Node | null | undefined): boolean {
  if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier') return false
  if (init.callee.name === 'defineProps') return init.arguments.length === 0
  const [props, defaults] = init.arguments
  return init.callee.name === 'withDefaults' && props?.type === 'CallExpression' &&
    props.callee.type === 'Identifier' && props.callee.name === 'defineProps' && props.arguments.length === 0 &&
    defaults?.type === 'ObjectExpression' && defaults.properties.every(prop =>
      prop.type === 'ObjectProperty' && !prop.computed && isLiteral(prop.value))
}

function isLiteral(value: { type: string }): boolean {
  return ['StringLiteral', 'BooleanLiteral', 'NumericLiteral', 'NullLiteral'].includes(value.type)
}
