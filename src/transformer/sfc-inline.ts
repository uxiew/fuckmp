import { parseExpression } from '@babel/parser'
import { VISITOR_KEYS, type Node } from '@babel/types'
import type { VueTemplateChild, VueTemplateElement, VueTemplateExpression, VueTemplateNode, VueTemplateProp } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { toKebabCase } from './vue-template-node-basic-utils.js'
import { renderWxmlString } from './wxml-literals.js'
import { restoreLegacyStaticStyleBinding } from './template-transformer-attribute-utils.js'

type Prop = { default?: unknown; type?: unknown; stringLiterals?: string[] }
export interface InlineSfc {
  root: VueTemplateElement
  scope: string
  css: string[]
  props: ReadonlyMap<string, Prop>
  aliases: ReadonlyMap<string, string>
  namespaces: ReadonlySet<string>
}

const bindings = new WeakMap<TransformContext, Map<string, InlineSfc>>()
const plainTags = new Set('view text div span p h1 h2 h3 section article main header footer block image img scroll-view icon slot button'.split(' '))
const identifier = /^[A-Za-z_$][\w$]*$/
const nativeAttr = /^(?:class|style|id|data-[\w-]+|aria-[\w-]+|hidden|key)$/
const nativeExpression = new Set([
  'ArrayExpression', 'BinaryExpression', 'BooleanLiteral', 'ConditionalExpression', 'Identifier',
  'LogicalExpression', 'MemberExpression', 'NullLiteral', 'NumericLiteral', 'ObjectExpression',
  'ObjectProperty', 'StringLiteral', 'UnaryExpression'
])

export function normalizeInlineSfcTag(name: string): string {
  return toKebabCase(name)
}

export function registerInlineSfc(context: TransformContext, tag: string, definition: InlineSfc): void {
  const map = bindings.get(context) ?? new Map()
  map.set(normalizeInlineSfcTag(tag), definition)
  bindings.set(context, map)
}

export function getInlineSfc(context: TransformContext, tag: string): InlineSfc | undefined {
  return bindings.get(context)?.get(normalizeInlineSfcTag(tag))
}

export function canInlineSfcTemplate(definition: InlineSfc): boolean {
  return visit(definition.root)
  function visit(node: VueTemplateNode): boolean {
    if (node.type === 1) {
      if (!plainTags.has(node.tag) || node.props.some(prop => {
        if (prop.type === 6) return prop.name === 'ref' || prop.name === 'slot' || /^(?:bind|catch|capture-|wx:)/.test(prop.name)
        return prop.name !== 'bind' || prop.arg?.type !== 4 || !prop.arg.isStatic ||
          prop.arg.content === 'ref' || node.tag === 'slot' || !validExpression(prop.exp)
      })) return false
      return node.children.every(visit)
    }
    if (node.type === 5) return validExpression(node.content)
    if (node.type === 8) return node.children.every(child => typeof child !== 'object' || visit(child))
    if (node.type === 12) return visit(node.content)
    if (node.type === 9) return node.branches.every(visit)
    if (node.type === 10) return (!node.condition || validExpression(node.condition)) && node.children.every(visit)
    return node.type === 2 || node.type === 3
  }
  function validExpression(exp: VueTemplateExpression | undefined) {
    return Boolean(exp && substitute(exp.loc.source, definition, () => 'null') !== undefined)
  }
}

export function inlineSfcCallIssue(node: VueTemplateElement, definition: InlineSfc): string | undefined {
  const supportedProp = (prop: VueTemplateProp) => {
    if (prop.type === 7 && ['if', 'else', 'else-if', 'for'].includes(prop.name)) return true
    if (prop.type === 7 && prop.name === 'on') {
      return prop.arg?.type === 4 && prop.arg.isStatic && definition.root.tag !== 'block'
    }
    const name = propName(prop)
    if (name === undefined) return false
    if (findProp(definition, name) !== undefined) return true
    if (!nativeAttr.test(name)) return false
    return definition.root.props.every(existing => propName(existing) !== name || name === 'style' ||
      name === 'class' && (existing.type === 6 || prop.type === 6))
  }
  const unsupported = node.props.find(prop => !supportedProp(prop))
  if (unsupported) return unsupported.loc.source
  const supportedSlots = node.children.every(child => {
    if (child.type !== 1) return true
    const slot = child.props.find(prop => prop.type === 7 && prop.name === 'slot')
    if (!slot) return !child.props.some(prop => prop.type === 6 && prop.name === 'slot')
    return child.tag === 'template' && child.props.length === 1 && slot.type === 7 && !slot.exp && slot.arg?.type === 4 && slot.arg.isStatic
  })
  return supportedSlots ? undefined : 'slot content'
}

export function expandInlineSfc(
  node: VueTemplateElement, definition: InlineSfc, result: TemplateTransformResult, context: TransformContext
): VueTemplateElement {
  for (const css of definition.css) (result.uiStyles ??= new Set()).add(css)
  const values = new Map<string, string>()
  const attrs: VueTemplateProp[] = []
  for (const attr of node.props) {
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
  const slots = new Map<string, VueTemplateChild[]>()
  for (const child of node.children) {
    const slot = child.type === 1 && child.props.find(prop => prop.type === 7 && prop.name === 'slot')
    if (slot && child.type === 1 && slot.type === 7 && slot.arg?.type === 4) slots.set(slot.arg.content, child.children)
    else if (child.type !== 3 && (child.type !== 2 || child.content.trim())) {
      const defaults = slots.get('default') ?? []
      defaults.push(child)
      slots.set('default', defaults)
    }
  }
  return element(definition.root, true)

  function expression(exp: VueTemplateExpression): VueTemplateExpression {
    const source = substitute(exp.loc.source, definition, value)!
    return { ...exp, ...(exp.type === 4 && { content: source }), loc: { ...exp.loc, source } }
  }
  function child(item: VueTemplateChild): VueTemplateChild[] {
    if (item.type === 1) {
      if (item.tag !== 'slot') return [element(item)]
      const name = item.props.find(prop => prop.type === 6 && prop.name === 'name')
      return slots.get(name?.type === 6 ? name.value?.content ?? 'default' : 'default') ?? item.children.flatMap(child)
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
    if (!root && context.hasScoped && item.tag !== 'block') append('data-v-fmp-inline', '')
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
      else props.push(attr)
    }
    return { ...item, props, children: item.children.flatMap(child) }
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

function substitute(source: string, definition: InlineSfc, value: (prop: string) => string): string | undefined {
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
      if (!nativeExpression.has(node.type)) return false
      if (node.type === 'MemberExpression') {
        if (node.object.type === 'Identifier' && definition.namespaces.has(node.object.name)) {
          const prop = !node.computed && node.property.type === 'Identifier' ? node.property.name
            : node.property.type === 'StringLiteral' ? node.property.value : undefined
          return prop !== undefined && replace(node, prop)
        }
        return visit(node.object) && (!node.computed || visit(node.property))
      }
      if (node.type === 'Identifier') {
        if (node.name === 'undefined') return true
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
