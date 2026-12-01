import { getSimpleVueExpression, type VueTemplateChild, type VueTemplateElement, type VueTemplateNode } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import { recordUnsupportedTemplateFeatures } from '@/utils/unsupported-template-utils.js'
import { nativeSfcFallbackSlots } from './sfc-native-events.js'
import type { TemplateTransformResult } from './template-transformer.js'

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

export function collectSuppliedSlots(children: readonly VueTemplateChild[]): Map<string, VueTemplateChild[]> {
  const slots = new Map<string, VueTemplateChild[]>()
  for (const child of children) {
    let name: string | null = 'default'
    let content = [child]
    if (child.type === 1) {
      if (child.tag === 'template' && child.props.some(prop => prop.type === 7 && prop.name === 'slot')) {
        name = resolveStaticSlotTemplateName(child)
        content = child.children
      } else {
        const slot = child.props.find(prop => prop.type === 6 && prop.name === 'slot')
        if (slot?.type === 6) name = slot.value?.content || 'default'
      }
    }
    if (!name || !hasSlotContent(content)) continue
    const nodes = slots.get(name) ?? []
    nodes.push(...content)
    slots.set(name, nodes)
  }
  return slots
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
  const provided = [...collectSuppliedSlots(node.children).keys()].filter(name => fallbackSlots.has(name))
  return provided.length
    ? ` fmp-slot-presence="{{ { ${provided.map(name => slotPresenceKey(name) + ': true').join(', ')} } }}"`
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
