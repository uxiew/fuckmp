import { parseExpression } from '@babel/parser'
import { VISITOR_KEYS, type Node } from '@babel/types'
import type { VueTemplateChild, VueTemplateElement, VueTemplateExpression, VueTemplateNode, VueTemplateProp } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import type { NamedWxs } from '@/compiler/compiler-wxs.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { toKebabCase } from './vue-template-node-basic-utils.js'
import { renderWxmlString } from './wxml-literals.js'
import { restoreLegacyStaticStyleBinding } from './template-transformer-attribute-utils.js'
import { collectSuppliedSlots, expandSuppliedSlot, staticSlotOutletName } from './vue-template-slot-fallback.js'

type Prop = { default?: unknown; type?: unknown; stringLiterals?: string[] }
export interface InlineSfc {
  filename: string
  root: VueTemplateElement
  scope: string
  css: string[]
  props: ReadonlyMap<string, Prop>
  aliases: ReadonlyMap<string, string>
  namespaces: ReadonlySet<string>
  children?: ReadonlyMap<string, InlineSfc>
  wxs?: readonly NamedWxs[]
}

const bindings = new WeakMap<TransformContext, Map<string, InlineSfc>>()
const scopedNodes = new WeakMap<VueTemplateElement, InlineSfc | null>()
const wxsScopes = new WeakMap<TransformContext, {
  occupied: Set<string>
  names: Map<InlineSfc, Map<string, string>>
  declarations: NamedWxs[]
}>()

export function reserveInlineWxsNames(context: TransformContext, template: string, bindings: ReadonlySet<string>): void {
  const occupied = new Set([...bindings, ...Array.from(template.matchAll(/[\w$]+/g), match => match[0])])
  for (const table of [context.props, context.data, context.computed, context.methods]) {
    Object.keys(table).forEach(name => occupied.add(name))
  }
  wxsScopes.set(context, { occupied, names: new Map(), declarations: [] })
}

export function collectInlineWxs(context: TransformContext): NamedWxs[] {
  return wxsScopes.get(context)?.declarations ?? []
}

function moduleNames(context: TransformContext, definition: InlineSfc): ReadonlyMap<string, string> | undefined {
  if (!definition.wxs?.length) return
  const scope = wxsScopes.get(context)!
  const known = scope.names.get(definition)
  if (known) return known
  const names = new Map<string, string>()
  const modules = new Set(context.templateWxsModules)
  for (const declaration of definition.wxs) {
    let name = declaration.name
    for (let index = 2; scope.occupied.has(name) || modules.has(name); index++) {
      name = `${declaration.name}_${index}`
    }
    names.set(declaration.name, name)
    modules.add(name)
    scope.declarations.push({ ...declaration, name })
  }
  context.templateWxsModules = modules
  scope.names.set(definition, names)
  return names
}
const plainTags = new Set('view text div span p h1 h2 h3 h4 h5 h6 ul ol li hr a navigator section article main header footer block image img scroll-view icon slot button'.split(' '))
const identifier = /^[A-Za-z_$][\w$]*$/
const nativeAttr = /^(?:class|style|id|data-[\w-]+|aria-[\w-]+|hidden|key)$/
const nativeExpression = new Set([
  'ArrayExpression', 'BinaryExpression', 'BooleanLiteral', 'ConditionalExpression', 'Identifier',
  'LogicalExpression', 'MemberExpression', 'NullLiteral', 'NumericLiteral', 'ObjectExpression',
  'ObjectProperty', 'StringLiteral', 'TemplateElement', 'TemplateLiteral', 'UnaryExpression'
])

export function normalizeInlineSfcTag(name: string): string {
  return toKebabCase(name)
}

export function registerInlineSfc(context: TransformContext, tag: string, definition: InlineSfc): void {
  const map = bindings.get(context) ?? new Map()
  map.set(normalizeInlineSfcTag(tag), definition)
  bindings.set(context, map)
}

export function hasInlineSfc(context: TransformContext): boolean {
  return bindings.has(context)
}

export function getInlineSfc(context: TransformContext, source: VueTemplateElement | string): InlineSfc | undefined {
  if (typeof source !== 'string') {
    if (scopedNodes.has(source)) return scopedNodes.get(source) ?? undefined
    return bindings.get(context)?.get(normalizeInlineSfcTag(source.tag))
  }
  return bindings.get(context)?.get(normalizeInlineSfcTag(source))
}

type InlineTemplateIssue = { line: number; reason: string }
export function inlineTemplateIssue(definition: InlineSfc): InlineTemplateIssue | undefined {
  return visit(definition.root)
  function visit(node: VueTemplateNode): InlineTemplateIssue | undefined {
    const issue = (reason: string, line = node.loc.start.line) => ({ line, reason })
    if (node.type === 1) {
      const nested = definition.children?.get(normalizeInlineSfcTag(node.tag))
      if (!plainTags.has(node.tag) && !nested) return issue(`<${node.tag}>`)
      const callIssue = nested && inlineSfcCallIssue(node, nested)
      if (callIssue) return callIssue
      const unsupported = node.props.find(prop => {
        if (prop.type === 6) return prop.name === 'ref' || prop.name === 'slot' || /^(?:bind|catch|capture-|wx:)/.test(prop.name)
        if (prop.name === 'on') return !isWxsInlineHandler(prop.exp, definition, prop.modifiers)
        return prop.name !== 'bind' || prop.arg?.type !== 4 || !prop.arg.isStatic ||
          prop.arg.content === 'ref' || node.tag === 'slot' && prop.arg.content === 'name' || !validExpression(prop.exp)
      })
      if (unsupported) return issue(unsupported.loc.source, unsupported.loc.start.line)
      return visitChildren(node.children)
    }
    if (node.type === 5) return validExpression(node.content) ? undefined : issue(node.loc.source)
    if (node.type === 8) return visitChildren(node.children.filter(child => typeof child === 'object'))
    if (node.type === 12) return visit(node.content)
    if (node.type === 9) return visitChildren(node.branches)
    if (node.type === 10) return node.condition && !validExpression(node.condition)
      ? issue(node.condition.loc.source, node.condition.loc.start.line) : visitChildren(node.children)
    if (node.type === 11) return issue('v-for')
    return node.type === 2 || node.type === 3 ? undefined : issue(node.loc.source)
  }
  function visitChildren(children: readonly VueTemplateNode[]): InlineTemplateIssue | undefined {
    for (const child of children) {
      const issue = visit(child)
      if (issue) return issue
    }
    return undefined
  }
  function validExpression(exp: VueTemplateExpression | undefined) {
    return Boolean(exp && substitute(exp.loc.source, definition, () => 'null', undefined, () => 'false') !== undefined)
  }
}

export function inlineSfcCallIssue(node: VueTemplateElement, definition: InlineSfc): InlineTemplateIssue | undefined {
  const supportedProp = (prop: VueTemplateProp) => {
    if (prop.type === 7 && ['if', 'else', 'else-if', 'for'].includes(prop.name)) return true
    if (prop.type === 7 && prop.name === 'slot') return !prop.arg ||
      prop.arg.type === 4 && prop.arg.isStatic && prop.arg.content === 'default'
    if (prop.type === 7 && prop.name === 'on') {
      return prop.arg?.type === 4 && prop.arg.isStatic && definition.root.tag !== 'block'
    }
    const name = propName(prop)
    if (name === undefined) return false
    if (findProp(definition, name) !== undefined) return true
    if (!nativeAttr.test(name)) return false
    return definition.root.props.every(existing => propName(existing) !== name || name === 'style' || name === 'class')
  }
  const unsupported = node.props.find(prop => !supportedProp(prop))
  if (unsupported) return { line: unsupported.loc.start.line, reason: unsupported.loc.source }
  const unsupportedSlot = node.children.find(child => {
    if (child.type !== 1) return false
    const slot = child.props.find(prop => prop.type === 7 && prop.name === 'slot')
    if (!slot) return child.props.some(prop => prop.type === 6 && prop.name === 'slot')
    return !(child.tag === 'template' && child.props.every(prop => prop === slot || prop.type === 7 && prop.name === 'if') && slot.type === 7 &&
      (!slot.arg || slot.arg.type === 4 && slot.arg.isStatic))
  })
  return unsupportedSlot ? { line: unsupportedSlot.loc.start.line, reason: 'unsupported slot content' } : undefined
}

export function expandInlineSfc(
  node: VueTemplateElement, definition: InlineSfc, result: TemplateTransformResult, context: TransformContext
): VueTemplateElement {
  const names = moduleNames(context, definition)
  for (const css of definition.css) (result.uiStyles ??= new Set()).add(css)
  const values = new Map<string, string>()
  const attrs: VueTemplateProp[] = []
  for (const attr of node.props) {
    if (attr.type === 7 && attr.name === 'slot') continue
    const name = propName(attr)
    const prop = name && findProp(definition, name)
    if (!prop) {
      attrs.push(attr)
      continue
    }
    if (attr.type === 6) {
      const value = attr.value?.content ?? ''
      values.set(prop, !value && isBoolean(definition.props.get(prop)) ? 'true' : renderWxmlString(value, result, context))
    } else if (attr.exp) {
      values.set(prop, attr.exp.loc.source)
    }
  }
  const value = (name: string): string => {
    const provided = values.get(name)
    if (provided !== undefined) return provided
    const prop = definition.props.get(name)
    const fallback = prop?.default ?? (isBoolean(prop) ? false : null)
    return typeof fallback === 'string' ? renderWxmlString(fallback, result, context) : JSON.stringify(fallback)
  }
  const slots = collectSuppliedSlots(node.children)
  const slotExpression = (slotName: string): string => {
    const supplied = slots.get(slotName)
    if (!supplied?.length) return 'false'
    if (supplied.some(entry => !entry.condition)) return 'true'
    return '(' + supplied.map(entry => '(' + entry.condition!.loc.source + ')').join(' || ') + ')'
  }
  return element(definition.root, true)

  function expression(exp: VueTemplateExpression): VueTemplateExpression {
    const source = substitute(exp.loc.source, definition, value, names, slotExpression)!
    return { ...exp, ...(exp.type === 4 && { content: source }), loc: { ...exp.loc, source } }
  }
  function child(item: VueTemplateChild): VueTemplateChild[] {
    if (item.type === 1) {
      if (item.tag !== 'slot') return [element(item)]
      return expandSuppliedSlot(slots.get(staticSlotOutletName(item) ?? 'default'), () => item.children.flatMap(child))
    }
    if (item.type === 5) return [{ ...item, content: expression(item.content) }]
    if (item.type === 8) return [{ ...item, children: item.children.map(part =>
      typeof part === 'object' && (part.type === 5 || part.type === 2) ? child(part)[0]! as typeof part : part) }]
    if (item.type === 12) return [{ ...item, content: child(item.content)[0]! as typeof item.content }]
    if (item.type === 9) return [{ ...item, branches: item.branches.map(branch => ({
      ...branch, ...(branch.condition && { condition: expression(branch.condition) }), children: branch.children.flatMap(child)
    })) }]
    return [item]
  }
  function element(item: VueTemplateElement, root = false): VueTemplateElement {
    const props = item.props.map(prop => prop.type === 7 && prop.exp ? { ...prop, exp: expression(prop.exp) } : prop)
    const append = (name: string, value: string) => {
      const index = props.findIndex(prop => prop.type === 6 && prop.name === name)
      const existing = props[index]
      const content = existing?.type === 6 && existing.value?.content ? existing.value.content + ' ' + value : value
      const attribute = { type: 6 as const, name, nameLoc: item.loc, loc: item.loc, value: { type: 2 as const, content, loc: item.loc } }
      if (index < 0) props.push(attribute)
      else props[index] = attribute
    }
    if (definition.scope && item.tag !== 'block') append('class', definition.scope)
    if (!root && context.hasScoped && item.tag !== 'block') append('data-fmp-inline', '')
    if (root) for (const attr of attrs) {
      if (propName(attr) === 'style') {
        const own = props.filter(prop => propName(prop) === 'style')
        if (own.length === 0) {
          props.push(attr)
          continue
        }
        const styleExpression = (prop: VueTemplateProp) => {
          const literal = prop.type === 6 ? prop.value?.content ?? '' : restoreLegacyStaticStyleBinding(prop)
          return literal !== null ? renderWxmlString(literal, result, context) : prop.type === 7 ? prop.exp?.loc.source ?? 'null' : 'null'
        }
        const source = '[' + [...own, attr].map(styleExpression).join(', ') + ']'
        const index = props.findIndex(prop => propName(prop) === 'style')
        for (let i = props.length - 1; i >= 0; i--) if (propName(props[i]!) === 'style') props.splice(i, 1)
        props.splice(index, 0, {
          type: 7, name: 'bind', rawName: ':style', modifiers: [], loc: attr.loc,
          arg: { type: 4, isStatic: true, content: 'style', constType: 3, loc: attr.loc },
          exp: { type: 4, isStatic: false, content: source, constType: 0, loc: { ...attr.loc, source } }
        })
      } else if (attr.type === 6 && attr.name === 'class') append(attr.name, attr.value?.content ?? '')
      else if (attr.type === 7 && propName(attr) === 'class') {
        const own = props.filter((prop): prop is Extract<VueTemplateProp, { type: 7 }> => prop.type === 7 && propName(prop) === 'class')
        if (own.length === 0) {
          props.push(attr)
          continue
        }
        const source = '[' + [...own, attr].map(prop => prop.exp?.loc.source ?? "''").join(', ') + ']'
        const index = props.findIndex(prop => prop.type === 7 && propName(prop) === 'class')
        for (let i = props.length - 1; i >= 0; i--) {
          if (props[i]!.type === 7 && propName(props[i]!) === 'class') props.splice(i, 1)
        }
        props.splice(index, 0, {
          type: 7, name: 'bind', rawName: ':class', modifiers: [], loc: attr.loc,
          arg: { type: 4, isStatic: true, content: 'class', constType: 3, loc: attr.loc },
          exp: { type: 4, isStatic: false, content: source, constType: 0, loc: { ...attr.loc, source } }
        })
      }
      else props.push(attr)
    }
    const expanded = { ...item, props, children: item.children.flatMap(child) }
    const nested = definition.children?.get(normalizeInlineSfcTag(item.tag))
    scopedNodes.set(expanded, nested ?? null)
    return expanded
  }
}

function propName(prop: VueTemplateProp): string | undefined {
  if (prop.type === 6) return prop.name
  if (prop.name === 'bind' && prop.arg?.type === 4 && prop.arg.isStatic) return prop.arg.content
  return undefined
}

function findProp(definition: InlineSfc, name: string): string | undefined {
  const normalized = name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
  return definition.props.has(normalized) ? normalized : undefined
}

function isBoolean(prop: Prop | undefined): boolean {
  return prop?.type === Boolean || prop?.type === 'Boolean'
}

function isWxsInlineHandler(
  exp: VueTemplateExpression | undefined, definition: InlineSfc,
  modifiers: ReadonlyArray<string | { content: string }>
): boolean {
  const member = /^\s*([\w$]+)\s*\.\s*[\w$]+\s*$/.exec(exp?.loc.source ?? '')
  return Boolean(member && definition.wxs?.some(({ name }) => name === member[1]) &&
    modifiers.every(modifier => ['stop', 'capture'].includes(typeof modifier === 'string' ? modifier : modifier.content)))
}

function substitute(
  source: string, definition: InlineSfc, value: (prop: string) => string, names?: ReadonlyMap<string, string>,
  slotValue?: (slotName: string) => string
): string | undefined {
  try {
    const ast = parseExpression(source)
    const changes: Array<{ start: number; end: number; replacement: string }> = []
    if (!visit(ast)) return undefined
    return changes.sort((a, b) => b.start - a.start)
      .reduce((text, edit) => text.slice(0, edit.start) + edit.replacement + text.slice(edit.end), source)

    function replace(node: Node, prop: string, prefix = '') {
      if (!definition.props.has(prop)) return false
      changes.push({ start: node.start!, end: node.end!, replacement: prefix + '(' + value(prop) + ')' })
      return true
    }
    function visit(node: Node): boolean {
      if (node.type === 'CallExpression') {
        const receiver = node.callee.type === 'MemberExpression' ? node.callee.object : undefined
        return receiver?.type === 'Identifier' && Boolean(definition.wxs?.some(({ name }) => name === receiver.name)) &&
          visit(node.callee) && node.arguments.every(visit)
      }
      if (!nativeExpression.has(node.type)) return false
      if (node.type === 'MemberExpression') {
        if (slotValue && node.object.type === 'Identifier' && node.object.name === '$slots') {
          const slotKey = !node.computed && node.property.type === 'Identifier' ? node.property.name
            : node.property.type === 'StringLiteral' ? node.property.value : undefined
          if (!slotKey) return false
          changes.push({ start: node.start!, end: node.end!, replacement: '(' + slotValue(slotKey) + ')' })
          return true
        }
        if (node.object.type === 'Identifier' && definition.namespaces.has(node.object.name)) {
          const prop = !node.computed && node.property.type === 'Identifier' ? node.property.name
            : node.property.type === 'StringLiteral' ? node.property.value : undefined
          return prop !== undefined && replace(node, prop)
        }
        return visit(node.object) && (!node.computed || visit(node.property))
      }
      if (node.type === 'Identifier') {
        if (node.name === 'undefined') return true
        if (definition.wxs?.some(({ name }) => name === node.name)) {
          const replacement = names?.get(node.name)
          if (replacement && replacement !== node.name) changes.push({ start: node.start!, end: node.end!, replacement })
          return true
        }
        return replace(node, definition.aliases.get(node.name) ?? node.name)
      }
      if (node.type === 'ObjectProperty') {
        if (node.computed || node.key.type !== 'Identifier' && node.key.type !== 'StringLiteral') return false
        if (node.key.type === 'StringLiteral' && !identifier.test(node.key.value) && /['"\\]/.test(node.key.value)) return false
        if (node.shorthand && node.value.type === 'Identifier') {
          return replace(node.value, definition.aliases.get(node.value.name) ?? node.value.name, node.value.name + ': ')
        }
        return visit(node.value)
      }
      if (node.type === 'LogicalExpression' && node.operator === '??') {
        const leftSub = substitute(source.slice(node.left.start!, node.left.end!), definition, value, names, slotValue)
        const rightSub = substitute(source.slice(node.right.start!, node.right.end!), definition, value, names, slotValue)
        if (leftSub === undefined || rightSub === undefined) return false
        changes.push({
          start: node.start!,
          end: node.end!,
          replacement: `((${leftSub}) != null ? (${leftSub}) : (${rightSub}))`
        })
        return true
      }
      if (node.type === 'TemplateLiteral') {
        const parts: Array<{ isString: boolean; code: string }> = []
        for (let i = 0; i < node.quasis.length; i++) {
          const text = node.quasis[i]!.value.cooked ?? node.quasis[i]!.value.raw
          if (text.length > 0) {
            const escaped = text
              .replace(/\\/g, '\\\\')
              .replace(/'/g, "\\'")
              .replace(/\r/g, '\\r')
              .replace(/\n/g, '\\n')
            parts.push({ isString: true, code: `'${escaped}'` })
          }
          if (i < node.expressions.length) {
            const expr = node.expressions[i]!
            const sub = substitute(source.slice(expr.start!, expr.end!), definition, value, names, slotValue)
            if (sub === undefined) return false
            parts.push({ isString: false, code: `(${sub})` })
          }
        }
        if (parts.length === 0) {
          changes.push({ start: node.start!, end: node.end!, replacement: "''" })
          return true
        }
        if (!parts[0]!.isString) parts.unshift({ isString: true, code: "''" })
        changes.push({
          start: node.start!,
          end: node.end!,
          replacement: `(${parts.map(p => p.code).join(' + ')})`
        })
        return true
      }
      const fields = node as unknown as Record<string, Node | Array<Node | null> | null | undefined>
      return (VISITOR_KEYS[node.type] ?? []).every(key => {
        const field = fields[key]
        return Array.isArray(field) ? field.every(item => item === null || visit(item)) : !field || visit(field)
      })
    }
  } catch {
    return undefined
  }
}
