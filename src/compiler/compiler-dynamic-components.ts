import { parseExpression } from '@babel/parser'
import type { Binding, NodePath, Scope } from '@babel/traverse'
import * as t from '@babel/types'
import MagicString from 'magic-string'
import type { ParseResult, TransformContext } from '@/types/index.js'
import { parseScript, traverseAST } from '@/utils/ast-utils.js'
import { getVueCallName } from '@/parser/script-binding-utils.js'
import { isMiniprogramNativeComponentTag } from '@/parser/template-parser-utils.js'
import type { VueTemplateElement, VueTemplateNode } from '@/parser/vue-template-ast.js'
import { toKebabCase } from '@/transformer/vue-template-node-basic-utils.js'
import { extractVueTemplateExpression, transformVueTemplateTagName } from '@/transformer/vue-template-node-utils.js'
import { nativeSfcSource } from '@/transformer/sfc-native-events.js'
import { getInlineSfc } from '@/transformer/sfc-inline.js'
import { resolveUiTag } from '@/transformer/ui/registry.js'
import { validateWxmlExpression } from '@/transformer/wxml-expression-utils.js'
import {
  dynamicComponentProp, isDynamicComponentTag, registerDynamicComponent,
  registerDynamicSelectorEvents,
  type DynamicComponentPlan
} from '@/transformer/vue-template-dynamic-components.js'

export class DynamicComponentError extends Error {
  constructor(readonly file: string, readonly line: number, reason: string) {
    super(`${file}:${line}: <component :is> ${reason}；请使用已导入组件、原生标签名或显式 v-if / v-else`)
  }
}

type Target = { tag: string; imported?: true }
type Domain = Map<string, Target>
type Site = {
  scope: Scope | undefined
  templateLocals?: ReadonlySet<string>
  edits: MagicString
  replaced: Set<t.Node>
  imports: Map<Binding, Fail>
  templateWrites: ReadonlyMap<string, readonly TemplateWrite[]>
  events: Map<number, string>
}
type TemplateWrite = { expression?: t.AssignmentExpression; source: string; offset: number; locals: ReadonlySet<string> }
type Fail = (reason: string) => never
type Pending = {
  offset: number
  node: VueTemplateElement
  selector?: string
  domain: Domain
  fail: Fail
}

export function analyzeDynamicComponents(parsed: ParseResult): { script?: string; pending: Pending[]; events: Map<number, string> } {
  const template = parsed.descriptor.template
  const pending: Pending[] = []
  const events = new Map<number, string>()
  if (!template?.ast || !/<(?:component|Component)[\s/>]/.test(template.content)) return { pending, events }

  const script = parsed.script?.content
  const edits = new MagicString(script ?? '')
  const replaced = new Set<t.Node>()
  const imports = new Map<Binding, Fail>()
  const templateWrites = new Map<string, TemplateWrite[]>()
  const selectors: Array<() => void> = []
  const directives: Array<() => void> = []
  let program: Scope | undefined
  function scriptScope(): Scope | undefined {
    if (!program && script !== undefined) {
      traverseAST(parseScript(script), { Program(path) { program = path.scope; path.stop() } })
    }
    return program
  }
  visit(template.ast, new Set(), false)
  if (selectors.length) {
    directives.forEach(read => read())
    selectors.forEach(analyze => analyze())
  }
  for (const [binding, fail] of imports) {
    for (const reference of binding.referencePaths) {
      if (replaced.has(reference.node) || reference.findParent(parent => parent.isTSType())) continue
      if (!canUseComponentToken(reference)) fail(`不能把组件 ${binding.identifier.name} 当作运行时对象使用`)
      replaceValue({ edits, replaced }, reference.node, tokenLiteral(binding.identifier.name))
    }
  }
  return { pending, events, ...(edits.hasChanged() && { script: edits.toString() }) }

  function visit(node: VueTemplateNode, locals: ReadonlySet<string>, keepAlive: boolean): void {
    if (node.type !== 0 && node.type !== 1) return
    const scoped = new Set(locals)
    if (node.type === 1) {
      keepAlive ||= node.tag === 'KeepAlive' || node.tag === 'keep-alive'
      const loop = node.props.find(prop => prop.type === 7 && prop.name === 'for')
      const loopArgs = loop?.type === 7 ? loop.forParseResult : undefined
      if (loopArgs) {
        for (const alias of [loopArgs.value, loopArgs.key, loopArgs.index]) {
          addPatternBindings(alias?.loc.source, scoped)
        }
      }
      const elementLocals = new Set(scoped)
      for (const prop of node.props) {
        if (prop.type !== 7 || !prop.exp || prop.name !== 'on' && prop.name !== 'model') continue
        const { exp } = prop
        directives.push(() => indexTemplateWrite(prop.name, exp.loc.source, prop.loc.start.offset - template!.loc.start.offset, elementLocals, templateWrites))
      }
      if (isDynamicComponentTag(node.tag)) selectors.push(() => {
        const line = node.loc.start.line
        const fail: Fail = reason => { throw new DynamicComponentError(parsed.filename, line, reason) }
        if (keepAlive) fail('微信原生条件分支不会保留 KeepAlive 的组件实例')
        if (node.props.some(prop => prop.type === 7 && prop.name === 'bind' &&
          (!prop.arg || prop.arg.type !== 4 || !prop.arg.isStatic))) fail('v-bind 展开或动态参数可能覆盖 is')
        const prop = node.props.find(prop => dynamicComponentProp(prop, 'is'))
        const key = node.props.find(prop => dynamicComponentProp(prop, 'key'))
        if (key?.type === 7) {
          const value = key.exp?.loc.source.trim()
          const item = loopArgs?.value?.loc.source
          if (!item || !value || value !== item && !(value.startsWith(item + '.') && /^[\w$]+$/.test(value.slice(item.length + 1)))) {
            fail('动态 :key 仅支持 v-for 循环项或其直接属性')
          }
        }
        if (!prop) fail('缺少可静态分析的 is 或 :is')
        const offset = node.loc.start.offset - template!.loc.start.offset
        const domain: Domain = new Map()
        let selector: string | undefined
        if (prop?.type === 6) {
          addString(domain, prop.value?.content ?? '')
        } else if (prop?.type === 7 && prop.exp) {
          // Vue's AST holds decoded attribute text in content and the original SFC text in loc.source.
          const source = ('content' in prop.exp ? prop.exp.content : prop.exp.loc.source).trim()
          const expression = readExpression(source, fail)
          const templateEdits = new MagicString(source)
          const templateReplaced = new Set<t.Node>()
          const scope = scriptScope()
          const site = { scope, templateLocals: elementLocals, edits: templateEdits, replaced: templateReplaced, imports, templateWrites, events }
          const scriptSite = { scope, edits, replaced, imports, templateWrites, events }
          if (!collect(expression, site, scriptSite, domain, new Set(), fail)) fail('无法静态确定全部候选组件')
          if (!templateReplaced.has(expression)) rewriteComponentUses(expression, site, fail)
          if (!templateReplaced.has(expression) && !t.isStringLiteral(expression)) selector = templateEdits.toString()
        } else {
          fail('缺少选择器表达式')
        }
        pending.push({ offset, node, domain, fail, ...(selector !== undefined && { selector }) })
      })
      const slot = node.props.find(prop => prop.type === 7 && prop.name === 'slot')
      if (slot?.type === 7) addPatternBindings(slot.exp?.loc.source, scoped)
    }
    node.children.forEach(child => visit(child, scoped, keepAlive))
  }
}

function indexTemplateWrite(kind: string, source: string, offset: number, locals: ReadonlySet<string>,
  writes: Map<string, TemplateWrite[]>): void {
  try {
    const expr = parseExpression(source)
    const target = kind === 'model' ? expr : t.isAssignmentExpression(expr) ? expr.left : t.isUpdateExpression(expr) ? expr.argument : undefined
    if (!t.isIdentifier(target) || locals.has(target.name)) return
    const list = writes.get(target.name) ?? []
    const expression = kind === 'on' && t.isAssignmentExpression(expr, { operator: '=' }) ? expr : undefined
    list.push({ source, offset, locals, ...(expression && { expression }) })
    writes.set(target.name, list)
  } catch {
    // Statement-list event handlers are not native inline updates.
  }
}

function rewriteComponentUses(expression: t.Expression, site: Site, fail: Fail, truthyRoot = false): void {
  traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
    ReferencedIdentifier(path) {
      if (site.replaced.has(path.node) || site.templateLocals?.has(path.node.name) || path.scope.hasBinding(path.node.name)) return
      const binding = site.scope?.getBinding(path.node.name)
      if (!binding || !site.imports.has(binding) && !isExplicitComponentImport(binding)) return
      if (!(truthyRoot && path.node === expression) && !canUseComponentToken(path)) {
        fail(`不能把组件 ${path.node.name} 当作运行时对象使用`)
      }
      replaceValue(site, path.node, tokenLiteral(path.node.name))
    }
  })
}

function addPatternBindings(source: string | undefined, bindings: Set<string>): void {
  if (!source) return
  try {
    const fn = parseExpression(`(${source}) => 0`)
    if (t.isArrowFunctionExpression(fn)) {
      for (const param of fn.params) Object.keys(t.getBindingIdentifiers(param)).forEach(name => bindings.add(name))
    }
  } catch {}
}

function readExpression(source: string, fail: Fail): t.Expression {
  try {
    return parseExpression(source)
  } catch {
    return fail('选择器不是可分析的原生表达式')
  }
}

function addString(domain: Domain, value: string): void {
  if (value) domain.set(value, { tag: value })
}

function collect(
  input: t.Node | null | undefined, site: Site, script: Site, domain: Domain, seen: Set<Binding>, fail: Fail
): boolean {
  const collectHere = (node: t.Node | undefined | null) => collect(node, site, script, domain, seen, fail)
  if (!input || t.isNullLiteral(input) || t.isBooleanLiteral(input, { value: false }) ||
    t.isNumericLiteral(input, { value: 0 })) return true
  if (t.isTSAsExpression(input) || t.isTSSatisfiesExpression(input) || t.isTSNonNullExpression(input) ||
    t.isTSTypeAssertion(input)) return collectHere(input.expression)
  if (t.isStringLiteral(input)) {
    addString(domain, input.value)
    return true
  }
  if (t.isConditionalExpression(input)) {
    rewriteComponentUses(input.test, site, fail, true)
    return collectHere(input.consequent) && collectHere(input.alternate)
  }
  if (t.isLogicalExpression(input)) {
    if (input.operator === '&&') {
      rewriteComponentUses(input.left, site, fail, true)
      return collectHere(input.right)
    }
    return collectHere(input.left) && collectHere(input.right)
  }
  if (t.isMemberExpression(input)) {
    if (!site.templateLocals && t.isIdentifier(input.object) && !input.computed && t.isIdentifier(input.property, { name: 'value' })) {
      const binding = site.scope?.getBinding(input.object.name)
      if (refCall(binding)) return collectBinding(binding!, true, script, domain, seen, fail)
    }
    return collectTable(input, site, script, domain, seen, fail)
  }
  if (!t.isIdentifier(input) || site.templateLocals?.has(input.name)) return false
  const binding = site.scope?.getBinding(input.name)
  if (!binding) return input.name === 'undefined'
  if (isComponentImport(binding)) {
    registerImport(binding, site, input, domain, fail)
    return true
  }
  return collectBinding(binding, Boolean(site.templateLocals), script, domain, seen, fail)
}

function isComponentImport(binding: Binding): boolean {
  const path = binding.path
  return (path.isImportDefaultSpecifier() || path.isImportSpecifier() && path.node.importKind !== 'type') &&
    path.parentPath.isImportDeclaration() && path.parentPath.node.importKind !== 'type'
}

function isExplicitComponentImport(binding: Binding): boolean {
  if (!isComponentImport(binding) || !binding.path.parentPath?.isImportDeclaration()) return false
  const source = binding.path.parentPath.node.source.value
  return source.endsWith('.vue') || source === 'fuckmp/ui' || source === 'fuckmp-ui'
}

function replaceValue(site: Pick<Site, 'edits' | 'replaced'>, node: t.Node, value: string): void {
  if (site.replaced.has(node)) return
  site.edits.overwrite(node.start!, node.end!, value)
  site.replaced.add(node)
}

function componentToken(name: string): string {
  return `__fmp_component:${name}`
}

function tokenLiteral(name: string): string {
  return `'${componentToken(name)}'`
}

function registerImport(binding: Binding, site: Site, node: t.Identifier, domain: Domain, fail: Fail, shorthand = false): void {
  const name = node.name
  domain.set(componentToken(name), { tag: name, imported: true })
  site.imports.set(binding, fail)
  replaceValue(site, node, (shorthand ? name + ': ' : '') + tokenLiteral(name))
}

function canUseComponentToken(reference: NodePath): boolean {
  const parent = reference.parentPath
  return Boolean(parent?.isBinaryExpression() && ['===', '!=='].includes(parent.node.operator) ||
    parent?.isUnaryExpression({ operator: '!' }) || parent?.isConditionalExpression() && parent.node.test === reference.node ||
    parent?.isIfStatement() && parent.node.test === reference.node)
}

function refCall(binding: Binding | undefined): { name: string; call: t.CallExpression } | undefined {
  if (!binding?.path.isVariableDeclarator() || !t.isCallExpression(binding.path.node.init)) return
  const call = binding.path.node.init
  const name = getVueCallName(call, binding.path.scope)
  if (name === 'ref' || name === 'shallowRef' || name === 'computed') return { name, call }
  return undefined
}

function collectBinding(binding: Binding, unwrap: boolean, script: Site, domain: Domain, seen: Set<Binding>, fail: Fail): boolean {
  if (seen.has(binding) || !binding.constant || !binding.path.isVariableDeclarator()) return false
  const site = { ...script, scope: binding.path.scope }
  const ref = refCall(binding)
  const next = new Set(seen).add(binding)
  const read = (value: t.Node | null | undefined, scope = site.scope) => collect(value, { ...site, scope }, script, domain, next, fail)
  if (!ref) return read(binding.path.node.init)
  if (!unwrap || !binding.path.scope.path.isProgram()) return false
  const [value] = ref.call.arguments
  if (ref.name === 'computed') {
    if (!t.isArrowFunctionExpression(value) && !t.isFunctionExpression(value)) return false
    if (value.async || value.generator || value.params.length) return false
    const fn = binding.path.get('init')
    if (!fn.isCallExpression()) return false
    const getter = fn.get('arguments')[0]!
    if (!getter.isFunction()) return false
    if (!t.isBlockStatement(value.body)) return read(value.body, getter.scope)
    let supported = true
    getter.traverse({
      Function(path) { path.skip() },
      ReturnStatement(path) { supported &&= read(path.node.argument, path.scope) }
    })
    return supported
  }
  if (ref.call.arguments.length > 1 || !read(value)) return false
  if (!binding.referencePaths.every(reference => {
    if (reference.findParent(parent => parent.isTSType())) return true
    const member = reference.parentPath
    if (!member?.isMemberExpression() || member.node.object !== reference.node || member.node.computed ||
      !t.isIdentifier(member.node.property, { name: 'value' })) return false
    const usage = member.parentPath
    if (usage?.isAssignmentExpression() && usage.node.left === member.node) {
      return usage.node.operator === '=' && read(usage.node.right, usage.scope)
    }
    return !usage?.isUpdateExpression() && !usage?.isUnaryExpression({ operator: 'delete' })
  })) return false
  for (const write of site.templateWrites.get(binding.identifier.name) ?? []) {
    if (!write.expression) return false
    const writeSite = { ...script, templateLocals: write.locals, edits: new MagicString(write.source), replaced: new Set<t.Node>() }
    if (!collect(write.expression.right, writeSite, script, domain, next, fail)) return false
    rewriteComponentUses(write.expression, writeSite, fail)
    if (writeSite.edits.hasChanged()) site.events.set(write.offset, writeSite.edits.toString())
  }
  return true
}

function collectTable(node: t.MemberExpression, site: Site, script: Site, domain: Domain, seen: Set<Binding>, fail: Fail): boolean {
  if (!t.isIdentifier(node.object) || site.templateLocals?.has(node.object.name)) return false
  const binding = site.scope?.getBinding(node.object.name)
  if (!binding?.constant || !binding.path.isVariableDeclarator() || seen.has(binding) ||
    !t.isObjectExpression(binding.path.node.init)) return false
  // Only read-only lookups can be represented by a table of component names.
  if (!binding.referencePaths.every(ref => {
    const member = ref.parentPath
    if (!member?.isMemberExpression() || member.node.object !== ref.node) return false
    const usage = member.parentPath
    return !(usage?.isAssignmentExpression() && usage.node.left === member.node) &&
      !usage?.isUpdateExpression() && !usage?.isUnaryExpression({ operator: 'delete' })
  })) return false
  const next = new Set(seen).add(binding)
  const tableSite = { ...script, scope: binding.path.scope }
  return binding.path.node.init.properties.every(prop => {
    if (!t.isObjectProperty(prop) || prop.computed || (!t.isIdentifier(prop.key) && !t.isStringLiteral(prop.key)) ||
      t.isIdentifier(prop.key, { name: '__proto__' }) || t.isStringLiteral(prop.key, { value: '__proto__' })) return false
    if (prop.shorthand && t.isIdentifier(prop.value)) {
      const importBinding = tableSite.scope.getBinding(prop.value.name)
      if (importBinding && isComponentImport(importBinding)) {
        registerImport(importBinding, tableSite, prop.value, domain, fail, true)
        return true
      }
    }
    return collect(prop.value, tableSite, script, domain, next, fail)
  })
}

export function prepareDynamicComponentPlans(
  pending: Pending[], events: ReadonlyMap<number, string>, context: TransformContext, configuredTags?: ReadonlySet<string>
): void {
  if (events.size) registerDynamicSelectorEvents(context, events)
  for (const { offset, node, selector, domain, fail } of pending) {
    const branches = new Map<string, string[]>()
    for (const [value, target] of domain) {
      const tag = resolveTag(target, context, configuredTags) ?? fail(`找不到原生候选 ${target.tag}`)
      const values = branches.get(tag) ?? []
      values.push(value)
      branches.set(tag, values)
    }
    const plan: DynamicComponentPlan = { branches }
    if (selector !== undefined && branches.size) {
      const expression = extractVueTemplateExpression(selector, context)
      if (validateWxmlExpression(expression, context) !== expression) fail('选择器无法转换为 WXML 表达式')
      plan.selector = expression
    }
    if (node.props.some(prop => dynamicComponentProp(prop, 'ref'))) fail('动态目标的模板 ref 无法保持 Vue 实例语义')
    registerDynamicComponent(context, offset, plan)
  }
}

export function dynamicComponentCalls(pending: Pending[], name: string): VueTemplateElement[] {
  return pending.flatMap(({ node, domain }) =>
    [...domain.values()].some(target => toKebabCase(target.tag) === toKebabCase(name))
      ? [{ ...node, tag: name, props: node.props.filter(prop => !dynamicComponentProp(prop, 'is') && !dynamicComponentProp(prop, 'key')) }]
      : [])
}

function resolveTag(target: Target, context: TransformContext, configuredTags?: ReadonlySet<string>): string | undefined {
  const tag = target.tag
  if (!target.imported && isMiniprogramNativeComponentTag(transformVueTemplateTagName(tag)) && tag === tag.toLowerCase()) return tag
  if (nativeSfcSource(context, tag) || getInlineSfc(context, tag) || resolveUiTag(tag, context)) {
    const name = [...context.components.keys(), ...(context.uiBindings?.keys() ?? [])]
      .find(name => toKebabCase(name) === toKebabCase(tag)) ?? tag
    const nativeTag = toKebabCase(name)
    if (/^[a-z][a-z0-9-]*$/.test(nativeTag)) return transformVueTemplateTagName(name) === nativeTag ? name : nativeTag
  }
  if (!target.imported && configuredTags?.has(toKebabCase(tag))) return toKebabCase(tag)
  return undefined
}
