import { getSimpleVueExpression, type VueTemplateChild, type VueTemplateElement, type VueTemplateExpression, type VueTemplateNode } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/unsupported-template-utils.js'
import { nativeSfcFallbackSlots } from './sfc-native-events.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { extractWxmlTemplateExpression } from './vue-template-node-utils.js'

export const slotPresenceProperty = 'fmpSlotPresence'

function slotPresenceKey(name: string): string {
  return 's_' + Buffer.from(name).toString('hex')
}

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

export function collectSlotFallbackNames(root: VueTemplateNode | undefined): ReadonlySet<string> {
  const names = new Set<string>()
  if (root) visit(root)
  return names

  function visit(node: VueTemplateNode): void {
    if (node.type === 1 && node.tag === 'slot' && hasSlotContent(node.children)) {
      const name = staticSlotOutletName(node)
      if (name !== undefined) names.add(name)
    }
    if (node.type === 0 || node.type === 1 || node.type === 10 || node.type === 11) node.children.forEach(visit)
    if (node.type === 9) node.branches.forEach(visit)
  }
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
