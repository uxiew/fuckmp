import type { VueTemplateElement, VueTemplateProp } from '@/parser/vue-template-ast.js'
import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from './template-transformer.js'
import { renderWxmlString } from './wxml-literals.js'

export type DynamicComponentPlan = { branches: ReadonlyMap<string, readonly string[]>; selector?: string }
const plans = new WeakMap<TransformContext, Map<number, DynamicComponentPlan>>()
const selectorEvents = new WeakMap<TransformContext, ReadonlyMap<number, string>>()

export function registerDynamicSelectorEvents(context: TransformContext, events: ReadonlyMap<number, string>): void {
  selectorEvents.set(context, events)
}

export function getDynamicSelectorEvent(context: TransformContext, offset?: number): string | undefined {
  return offset === undefined ? undefined : selectorEvents.get(context)?.get(offset)
}

export function isDynamicComponentTag(tag: string): boolean {
  return tag === 'component' || tag === 'Component'
}

export function dynamicComponentProp(prop: VueTemplateProp, key: string): boolean {
  return prop.type === 6 ? prop.name === key :
    prop.name === 'bind' && prop.arg?.type === 4 && prop.arg.isStatic && prop.arg.content === key
}

export function registerDynamicComponent(context: TransformContext, offset: number, plan: DynamicComponentPlan): void {
  const map = plans.get(context) ?? new Map()
  map.set(offset, plan)
  plans.set(context, map)
}

export function renderDynamicComponent(
  node: VueTemplateElement, result: TemplateTransformResult, context: TransformContext,
  render: (node: VueTemplateElement) => string
): string {
  const offset = node.loc.start.offset
  const plan = plans.get(context)?.get(offset)
  if (!plan) return ''
  ;(result.loweredDynamicComponents ??= new Set()).add(offset)
  if (!plan.branches.size) return ''
  const props = node.props.filter(prop => !dynamicComponentProp(prop, 'is') && !dynamicComponentProp(prop, 'key'))
  const renderTag = (tag: string) => render(cloneBranch({ ...node, tag, props }))
  if (plan.selector === undefined) return renderTag(plan.branches.keys().next().value!)
  const selector = /^[\w$]+$/.test(plan.selector) ? plan.selector : `(${plan.selector})`
  const branches = [...plan.branches].map(([tag, values], index) => {
    const condition = values.map(value => `${selector} === ${renderWxmlString(value, result, context)}`).join(' || ')
    const expression = condition.replace(/"/g, '&quot;')
    return `<block wx:${index === 0 ? 'if' : 'elif'}="{{${expression}}}">${renderTag(tag)}</block>`
  })
  return `<block>${branches.join('')}</block>`
}

// Scoped-slot lowering mutates each branch's AST. Vue codegen nodes can contain symbols.
function cloneBranch<T>(value: T, seen = new WeakMap<object, object>()): T {
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value) as T
  const copy: Record<string, unknown> = Array.isArray(value) ? [] as unknown as Record<string, unknown> : {}
  seen.set(value, copy)
  for (const [key, child] of Object.entries(value)) copy[key] = cloneBranch(child, seen)
  return copy as T
}
