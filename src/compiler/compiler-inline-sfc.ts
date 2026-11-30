import { parse, parseExpression } from '@babel/parser'
import type { Node } from '@babel/types'
import { compileTemplate } from '@vue/compiler-sfc'
import postcss from 'postcss'
import { createHash } from 'node:crypto'
import type { VueTemplateElement, VueTemplateNode } from '@/parser/vue-template-ast.js'
import type { ParseResult, TransformContext, TransformProp } from '@/types/index.js'
import { inlineSfcCallIssue, canInlineSfcTemplate, normalizeInlineSfcTag, type InlineSfc } from '@/transformer/sfc-inline.js'
import type { NamedWxs } from './compiler-wxs.js'
import { nativeChangeModelTags } from '@/transformer/vue-template-node-basic-utils.js'
import { generateStyleScopeId } from '@/transformer/style-transformer-utils.js'
import { transformVueStyleBlocks, type CompilerStylePipelineDependencies, type CompilerStylePipelineOptions } from './compiler-style-utils.js'

export async function analyzeInlineSfc(
  input: ParseResult, context: TransformContext, dependencies: CompilerStylePipelineDependencies, options: CompilerStylePipelineOptions,
  packageAssets: boolean, nestedComponents: ReadonlyMap<string, InlineSfc>, wxs: readonly NamedWxs[]
): Promise<InlineSfc | undefined> {
  const { descriptor, filename } = input
  if (!descriptor.template || descriptor.template.src || descriptor.template.lang || descriptor.script || descriptor.scriptSetup?.src) return
  if (descriptor.styles.some(style => style.src || style.module || !style.scoped)) return
  if (Object.values(context.props).some(prop => typeof prop === 'function' ||
    prop.default != null && !['string', 'boolean', 'number'].includes(typeof prop.default))) return
  const { ast, errors } = compileTemplate({
    id: filename, filename, source: descriptor.template.content,
    compilerOptions: { mode: 'module', isCustomElement: tag => nativeChangeModelTags.has(tag), hoistStatic: false }
  })
  const children = ast?.children.filter(child => child.type !== 3 && (child.type !== 2 || child.content.trim()))
  const root = children?.[0]
  if (errors.length || children?.length !== 1 || root?.type !== 1 || root.tag === 'slot' || root.tag === 'block') return
  const definition: InlineSfc = {
    root,
    scope: descriptor.styles.length ? `fmp-sfc-${createHash('sha256').update(filename).digest('hex').slice(0, 12)}` : '',
    css: [],
    props: new Map(Object.entries(context.props).flatMap(([name, prop]) => typeof prop === 'function' ? [] : [[name, prop]])),
    aliases: context.propAliases ?? new Map(),
    namespaces: context.propNamespaces ?? new Set(),
    children: nestedComponents,
    wxs
  }
  if (!canInlineSfcTemplate(definition)) return
  const source = descriptor.styles.map(style => style.content).join('\n')
  if (/v-bind\s*\(|:deep\b|:slotted\b|:global\b|::v-deep|>>>|\/deep\/|@/.test(source) ||
    !packageAssets && /url\s*\(/.test(source)) return
  if (source) {
    const marker = `[data-v-${generateStyleScopeId(filename)}]`
    for (const style of await transformVueStyleBlocks(input.styles, context, dependencies, options)) {
      const css = postcss.parse(style.wxss)
      let supported = true
      css.walkRules(rule => {
        if (/(^|[\s>+~,])\*(?=$|[\s>+~,.#:[\]])/.test(rule.selector) ||
          !rule.selector.includes(marker)) supported = false
        rule.selector = rule.selector.replaceAll(marker, '.' + definition.scope)
      })
      if (!supported) return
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

export function inlineCallerIssue(caller: ParseResult, name: string, definition: InlineSfc): string | undefined {
  const calls = componentCalls(caller, name)
  if (calls.length === 0) return 'component is not used in the template'
  for (const call of calls) {
    const issue = inlineSfcCallIssue(call, definition)
    if (issue) return 'unsupported attribute or slot: ' + issue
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

export function isPropOnlySetup(source: string | undefined): boolean {
  if (!source) return true
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] })
  return ast.program.body.every(statement => {
    if (statement.type === 'TSTypeAliasDeclaration' || statement.type === 'TSInterfaceDeclaration') return true
    if (statement.type === 'ImportDeclaration') {
      return statement.importKind === 'type' || statement.specifiers.length > 0 &&
        statement.specifiers.every(spec => spec.type !== 'ImportNamespaceSpecifier')
    }
    if (statement.type === 'ExpressionStatement') return isPropMacro(statement.expression)
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') return false
    return statement.declarations.every(({ init, id }) => {
      if (id.type === 'ObjectPattern' && id.properties.some(prop => prop.type !== 'ObjectProperty' ||
        prop.computed || prop.value.type !== 'Identifier' && (prop.value.type !== 'AssignmentPattern' ||
          prop.value.left.type !== 'Identifier' || !isLiteral(prop.value.right)))) return false
      return (id.type === 'Identifier' || id.type === 'ObjectPattern') && isPropMacro(init)
    })
  })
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
