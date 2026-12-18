import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { getStaticPropertyKey } from '@/parser/script-static-value.js'
import { getSimpleVueExpression, type VueTemplateExpression, type VueTemplateFor, type VueTemplateNode, type VueTemplateProp } from '@/parser/vue-template-ast.js'
import { traverseAST } from '@/utils/index.js'
import type { TransformContext } from '@/types/index.js'
import { restoreLegacyStaticStyleBinding } from './template-transformer-attribute-utils.js'

export class StaticTemplateLoweringError extends Error {
  constructor(readonly line: number, message: string) { super(message) }
}

function simple(expression: VueTemplateExpression, content: string) {
  return { type: 4 as const, content, loc: { ...expression.loc, source: content }, isStatic: false, constType: 0 as const }
}

function parse(source: string) {
  try { return parseExpression(source, { plugins: ['typescript'] }) } catch { return undefined }
}

export function expandStaticObjectBindings(props: VueTemplateProp[], normalize: (name: string) => string): VueTemplateProp[] {
  const expanded = new Map<VueTemplateProp, VueTemplateProp[]>()
  const hasShow = props.some(prop => prop.type === 7 && prop.name === 'show')
  for (const prop of props) {
    if (prop.type !== 7 || prop.name !== 'bind' || prop.arg || !prop.exp) continue
    const source = prop.exp.loc.source
    const object = parse(source)
    if (!t.isObjectExpression(object)) continue
    const fail = () => new StaticTemplateLoweringError(prop.loc.start.line,
      'v-bind 对象字面量仅支持静态属性键和值表达式；请改用显式 :prop 绑定')
    const entries = new Map<string, VueTemplateProp>()
    for (const entry of object.properties) {
      const key = t.isObjectProperty(entry) && !entry.computed && getStaticPropertyKey(entry)
      if (!key || !/^[a-zA-Z_][\w-]*$/.test(key) || !t.isObjectProperty(entry) ||
        !t.isExpression(entry.value) || /^(?:key$|ref(?:$|_)|is$|slot$|on[A-Z]|bind|catch)/.test(key) || key === '__proto__') throw fail()
      if (key !== 'class' && key !== 'style' && prop.modifiers.length) throw fail()
      if (key === 'hidden' && hasShow) throw new StaticTemplateLoweringError(prop.loc.start.line,
        'v-show 与 v-bind 对象中的 hidden 冲突；请把显示条件合并到 v-show')
      entries.set(key, { ...prop, arg: { ...simple(prop.exp, key), isStatic: true },
        exp: simple(prop.exp, source.slice(entry.value.start!, entry.value.end!)) })
    }
    expanded.set(prop, [...entries.values()])
  }
  if (!expanded.size) return props

  const result: (VueTemplateProp | undefined)[] = []
  const attrs = new Map<string, number>()
  const merged = new Map<string, { prop: Extract<VueTemplateProp, { type: 7 }>; sources: string[] }>()
  const mergeKeys = new Set([...expanded.values()].flat().map(prop => prop.type === 7 ? getSimpleVueExpression(prop.arg) : undefined))
  for (const prop of props.flatMap(prop => expanded.get(prop) ?? [prop])) {
    const name = prop.type === 6 ? prop.name : prop.name === 'bind' && prop.arg?.type === 4 && prop.arg.isStatic ? prop.arg.content : undefined
    if (!name || name === 'key') { result.push(prop); continue }
    if ((name === 'class' || name === 'style') && mergeKeys.has(name)) {
      const seed = [...expanded.values()].flat().find(entry => entry.type === 7 && getSimpleVueExpression(entry.arg) === name)
      if (seed?.type !== 7 || !seed.exp) continue
      const entry = merged.get(name) ?? { prop: seed, sources: [] }
      const literal = prop.type === 6 ? prop.value?.content ?? '' : restoreLegacyStaticStyleBinding(prop)
      entry.sources.push(literal !== null ? JSON.stringify(literal) : prop.type === 7 ? prop.exp?.loc.source ?? name : name)
      merged.set(name, entry)
      continue
    }
    const normalized = normalize(name)
    const old = attrs.get(normalized)
    if (old !== undefined) result[old] = undefined
    attrs.set(normalized, result.length)
    result.push(prop)
  }
  for (const { prop, sources } of merged.values()) {
    result.push({ ...prop, exp: simple(prop.exp!, sources.length === 1 ? sources[0]! : '[' + sources.join(', ') + ']') })
  }
  return result.filter((prop): prop is VueTemplateProp => !!prop)
}

export function readLoopPattern(node: VueTemplateFor, context: TransformContext) {
  const source = node.valueAlias?.loc?.source ?? getSimpleVueExpression(node.valueAlias)
  if (!source || /^[\w$]+$/.test(source)) return undefined
  const fail = () => new StaticTemplateLoweringError(node.loc.start.line,
    'v-for 解构仅支持数组遍历中的浅层静态对象字段；请改用 item，并通过 item.字段 读取')
  const fn = parse(`(${source}) => {}`)
  const pattern = t.isArrowFunctionExpression(fn) ? fn.params[0] : undefined
  if (!t.isObjectPattern(pattern) || node.objectIndexAlias) throw fail()
  let item = `__fmpRow${node.loc.start.offset}`
  while (node.loc.source.includes(item) || [context.data, context.props, context.computed, context.methods].some(table => Object.hasOwn(table, item))) item += '_'
  const bindings = new Map<string, string>()
  for (const prop of pattern.properties) {
    const key = t.isObjectProperty(prop) && !prop.computed && getStaticPropertyKey(prop)
    if (!key || !/^[\w$]+$/.test(key) || !t.isObjectProperty(prop) || !t.isIdentifier(prop.value) || key === '__proto__') throw fail()
    bindings.set(prop.value.name, key)
  }
  return { item, bindings }
}

export function rewriteLoopExpression<E extends VueTemplateExpression | undefined>(exp: E, item: string, bindings: ReadonlyMap<string, string>): E {
  if (!exp || !bindings.size) return exp
  const source = exp.loc.source || getSimpleVueExpression(exp) || ''
  const node = parse(source)
  if (!node) return exp
  const edits: [number, number, string][] = []
  traverseAST(t.file(t.program([t.expressionStatement(node)])), {
    Identifier(path) {
      const { name, start, end } = path.node
      const key = bindings.get(name)
      if (!key || start == null || end == null || path.scope.hasBinding(name)) return
      if ((path.parentPath.isAssignmentExpression() && path.key === 'left') || path.parentPath.isUpdateExpression()) {
        throw new StaticTemplateLoweringError(exp.loc.start.line, 'v-for 解构别名不能直接写入；请改用 item.字段')
      }
      if (!path.isReferencedIdentifier()) return
      const prefix = path.parentPath.isObjectProperty({ shorthand: true }) ? `${name}: ` : ''
      edits.push([start, end, prefix + item + (/^\d/.test(key) ? `[${JSON.stringify(key)}]` : '.' + key)])
    }
  })
  if (!edits.length) return exp
  const content = edits.sort((a, b) => b[0] - a[0]).reduce((text, [start, end, value]) =>
    text.slice(0, start) + value + text.slice(end), source)
  return simple(exp, content) as E
}

export function rewriteLoopChild(node: VueTemplateNode, item: string, bindings: ReadonlyMap<string, string>): VueTemplateNode {
  const rewrite = <E extends VueTemplateExpression | undefined>(exp: E) => rewriteLoopExpression(exp, item, bindings)
  const children = (nodes: readonly VueTemplateNode[], scope = bindings) => nodes.map(child => rewriteLoopChild(child, item, scope))
  if (!bindings.size) return node
  switch (node.type) {
    case 1: {
      let scope = bindings
      const slot = node.props.find(prop => prop.type === 7 && prop.name === 'slot')
      if (slot?.type === 7 && slot.exp) {
        scope = withoutPatternBindings(bindings, [slot.exp.loc.source])
      }
      return { ...node, props: node.props.map(prop => prop.type !== 7 || prop.name === 'slot' ? prop :
        { ...prop, exp: rewriteLoopExpression(prop.exp, item, scope), arg: prop.arg?.type === 4 && prop.arg.isStatic ? prop.arg : rewrite(prop.arg) }),
      children: children(node.children, scope) as typeof node.children }
    }
    case 5: return { ...node, content: rewrite(node.content) as typeof node.content }
    case 8: return { ...node, children: node.children.map(child => typeof child === 'object' ? rewriteLoopChild(child, item, bindings) : child) as typeof node.children }
    case 9: return { ...node, branches: children(node.branches) as typeof node.branches }
    case 10: return { ...node, condition: rewrite(node.condition), children: children(node.children) as typeof node.children }
    case 11: return { ...node, source: rewrite(node.source), children: children(node.children,
      withoutPatternBindings(bindings, [node.valueAlias?.loc.source, node.keyAlias?.loc.source, node.objectIndexAlias?.loc.source])) as typeof node.children }
    case 12: return { ...node, content: rewriteLoopChild(node.content, item, bindings) as typeof node.content }
    default: return node
  }
}

function withoutPatternBindings(bindings: ReadonlyMap<string, string>, params: (string | undefined)[]) {
  const fn = parse(`(${params.filter(Boolean).join(',')}) => {}`)
  const shadowed = t.isArrowFunctionExpression(fn) ? Object.assign({}, ...fn.params.map(param => t.getBindingIdentifiers(param))) : {}
  return new Map([...bindings].filter(([name]) => !Object.hasOwn(shadowed, name)))
}
