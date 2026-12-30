import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { getSimpleVueExpression, type VueTemplateChild, type VueTemplateElement, type VueTemplateExpression, type VueTemplateNode } from '@/parser/vue-template-ast.js'
import { collectScriptUseSlotsInfo, readAttrsMember } from '@/parser/script-native-attrs.js'
import type { TransformContext } from '@/types/index.js'
import { traverseAST } from '@/utils/index.js'
import { slotPresenceKey, slotPresenceProperty } from '@/utils/native-attrs.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/unsupported-template-utils.js'
import { nativeSfcFallbackSlots } from './sfc-native-events.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { extractWxmlTemplateExpression } from './vue-template-node-utils.js'

export { slotPresenceKey, slotPresenceProperty }

export function staticSlotOutletName(node: VueTemplateElement): string | undefined {
  if (node.props.some(prop => prop.type === 7 && prop.name === 'bind' &&
    (prop.arg?.type !== 4 || !prop.arg.isStatic || prop.arg.content === 'name'))) return undefined
  const name = node.props.find(prop => prop.type === 6 && prop.name === 'name')
  return name?.type === 6 ? name.value?.content || 'default' : 'default'
}

export function resolveStaticSlotTemplateName(node: VueTemplateElement): string | null {
  if (node.tag !== 'template') return null
  const slot = node.props.find(prop => prop.type === 7 && prop.name === 'slot')
  if (slot?.type !== 7 || slot.exp || (slot.arg && (slot.arg.type !== 4 || !slot.arg.isStatic))) return null
  return getSimpleVueExpression(slot.arg) || 'default'
}

export function hasSlotContent(children: readonly VueTemplateChild[]): boolean {
  return children.some(child => {
    if (child.type === 3) return false
    if (child.type === 2) return Boolean(child.content.trim())
    if (child.type === 12 && child.content.type === 2) return Boolean(child.content.content.trim())
    return true
  })
}

type SlotContent = { children: VueTemplateChild[]; condition?: VueTemplateExpression }

function slotCondition(node: VueTemplateElement): VueTemplateExpression | undefined {
  const condition = node.props.find(prop => prop.type === 7 && prop.name === 'if')
  return condition?.type === 7 ? condition.exp : undefined
}

export function collectSuppliedSlots(children: readonly VueTemplateChild[]): Map<string, SlotContent[]> {
  const slots = new Map<string, SlotContent[]>()
  for (const child of children) {
    let name: string | null = 'default'
    let content = [child]
    let condition: VueTemplateExpression | undefined
    if (child.type === 1) {
      if (child.tag === 'template' && child.props.some(prop => prop.type === 7 && prop.name === 'slot')) {
        name = resolveStaticSlotTemplateName(child)
        content = child.children
        condition = slotCondition(child)
      } else {
        const slot = child.props.find(prop => prop.type === 6 && prop.name === 'slot')
        if (slot?.type === 6) name = slot.value?.content || 'default'
      }
    }
    if (!name || !hasSlotContent(content)) continue
    const nodes = slots.get(name) ?? []
    nodes.push({ children: content, ...(condition && { condition }) })
    slots.set(name, nodes)
  }
  return slots
}

export function expandSuppliedSlot(content: SlotContent[] | undefined, fallback: () => VueTemplateChild[]): VueTemplateChild[] {
  if (!content?.length) return fallback()
  const first = content[0]!.condition
  if (content.length === 1 && first) {
    return [{ type: 9, loc: first.loc, branches: [
      { type: 10, loc: first.loc, condition: first, children: content[0]!.children },
      { type: 10, loc: first.loc, condition: undefined, children: fallback() }
    ] }]
  }
  const nodes = content.flatMap(({ children, condition }): VueTemplateChild[] => condition
    ? [{ type: 9, loc: condition.loc, branches: [{ type: 10, loc: condition.loc, condition, children }] }]
    : children)
  if (first && content.every(entry => entry.condition)) {
    const source = '!(' + content.map(entry => `(${entry.condition!.loc.source})`).join(' || ') + ')'
    const loc = { ...first.loc, source }
    const condition = { type: 4 as const, isStatic: false, constType: 0 as const, content: source, loc }
    nodes.push({ type: 9, loc, branches: [{ type: 10, loc, condition, children: fallback() }] })
  }
  return nodes
}

export function renderStaticSlotTemplate(
  node: VueTemplateElement, name: string, context: TransformContext,
  renderChild: (child: VueTemplateChild) => string
): string {
  if (!hasSlotContent(node.children)) return ''
  const condition = slotCondition(node)
  const gate = condition ? ` wx:if="{{${extractWxmlTemplateExpression(condition, context).replace(/"/g, '&quot;')}}}"` : ''
  const children = node.children.map(renderChild).join('')
  if (name !== 'default') return `<view slot="${name}"${gate}>${children}</view>`
  return gate ? `<block${gate}>${children}</block>` : children
}

export function collectSlotFallbackNames(root: VueTemplateNode | undefined, scriptContent?: string): ReadonlySet<string> {
  const scriptSlots = collectScriptUseSlotsInfo(scriptContent)
  const names = new Set<string>(scriptSlots.keys)
  const slotBindings = scriptSlots.bindings
  if (root) visit(root)
  return names

  function visit(node: VueTemplateNode): void {
    if (node.type === 1) {
      if (node.tag === 'slot' && hasSlotContent(node.children)) {
        const name = staticSlotOutletName(node)
        if (name !== undefined) names.add(name)
      }
      for (const prop of node.props ?? []) {
        if (prop.type === 7 && prop.exp) collectStaticSlotReads(readVueExpressionSource(prop.exp), names, slotBindings)
      }
    }
    if (node.type === 5 && node.content) {
      collectStaticSlotReads(readVueExpressionSource(node.content), names, slotBindings)
    }
    if (node.type === 8) {
      if (node.loc?.source) collectStaticSlotReads(node.loc.source, names, slotBindings)
      node.children?.forEach(child => { if (typeof child === 'object') visit(child as VueTemplateNode) })
    }
    if (node.type === 12 && node.content) visit(node.content)
    if (node.type === 10 && node.condition) collectStaticSlotReads(readVueExpressionSource(node.condition), names, slotBindings)
    if (node.type === 11 && node.source) collectStaticSlotReads(readVueExpressionSource(node.source), names, slotBindings)
    if (node.type === 0 || node.type === 1 || node.type === 10 || node.type === 11) node.children.forEach(visit)
    if (node.type === 9) node.branches.forEach(visit)
  }
}

function readVueExpressionSource(exp: VueTemplateExpression): string {
  return ('content' in exp && typeof exp.content === 'string' && exp.content) ? exp.content : exp.loc?.source ?? ''
}

function collectStaticSlotReads(source: string, names: Set<string>, slotBindings?: ReadonlySet<string>): void {
  const hasBinding = Boolean(slotBindings?.size && Array.from(slotBindings).some(binding => source.includes(binding)))
  if (!source.includes('$slots') && !hasBinding) return
  let expression: t.Expression
  try {
    expression = parseExpression(source)
  } catch {
    return
  }
  traverseAST(t.file(t.program([t.expressionStatement(expression)])), {
    ReferencedIdentifier(path) {
      const idName = path.node.name
      if ((idName !== '$slots' && !slotBindings?.has(idName)) || path.scope.hasBinding(idName)) return
      const parent = path.parentPath
      if (!(parent.isMemberExpression() || parent.isOptionalMemberExpression()) || parent.node.object !== path.node) return
      const grandParent = parent.parentPath
      if (grandParent && ((grandParent.isCallExpression() || grandParent.isOptionalCallExpression()) && grandParent.node.callee === parent.node ||
        (grandParent.isMemberExpression() || grandParent.isOptionalMemberExpression()) && grandParent.node.object === parent.node)) {
        return
      }
      const key = readAttrsMember(parent.node)
      if (key) names.add(key)
    }
  })
}

export function renderNativeSlotPresence(node: VueTemplateElement, tag: string, context: TransformContext): string {
  const fallbackSlots = nativeSfcFallbackSlots(context, tag)
  if (!fallbackSlots) return ''
  const provided = [...collectSuppliedSlots(node.children)].filter(([name]) => fallbackSlots.has(name))
  return provided.length
    ? ` fmp-slot-presence="{{ { ${provided.map(([name, content]) => {
      const present = content.every(entry => entry.condition)
        ? content.map(entry => `(${extractWxmlTemplateExpression(entry.condition, context)})`).join(' || ')
        : 'true'
      return `${slotPresenceKey(name)}: ${present.replace(/"/g, '&quot;')}`
    }).join(', ')} } }}"`
    : ''
}

export function renderSlotOutlet(
  node: VueTemplateElement, outlet: string, name: string | undefined, context: TransformContext, result: TemplateTransformResult,
  renderChild: (child: VueTemplateChild) => string
): string {
  if (node.props.some(prop => prop.type === 7 && prop.name === 'bind' && getSimpleVueExpression(prop.arg) !== 'name')) {
    ;(result.slotWarnings ??= []).push({
      line: node.loc.start.line,
      message: '作用域插槽声明降级: 微信原生 <slot> 不会传递插槽参数，仅支持编译期可解析的透传'
    })
  }
  if (!hasSlotContent(node.children)) return outlet
  if (name === undefined) {
    recordUnsupportedTemplateFeatures(context, 'dynamic slots')
    ;(result.slotWarnings ??= []).push({
      line: node.loc.start.line,
      message: '插槽默认内容降级: 微信原生 <slot> 的动态名称无法判断是否提供插槽内容，省略默认内容'
    })
    return outlet
  }
  const fallback = node.children.map(child => renderChild(child)).join('')
  if (context.isPage) return `<block>${fallback}</block>`
  result.hasNativeSlotFallback = true
  const provided = `${slotPresenceProperty}.${slotPresenceKey(name)}`
  return `<block><block wx:if="{{${provided}}}">${outlet}</block><block wx:else>${fallback}</block></block>`
}
