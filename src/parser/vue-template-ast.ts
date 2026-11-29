import type { SFCTemplateCompileResults } from '@vue/compiler-sfc'

export type VueTemplateRoot = NonNullable<SFCTemplateCompileResults['ast']>
export type VueTemplateChild = VueTemplateRoot['children'][number]
export type VueTemplateElement = Extract<VueTemplateChild, { type: 1 }>
export type VueTemplateText = Extract<VueTemplateChild, { type: 2 }>
export type VueTemplateInterpolation = Extract<VueTemplateChild, { type: 5 }>
export type VueTemplateProp = VueTemplateElement['props'][number]
export type VueTemplateDirective = Extract<VueTemplateProp, { type: 7 }>
export type VueTemplateExpression = NonNullable<VueTemplateDirective['exp']>
export type VueTemplateIf = Extract<VueTemplateChild, { type: 9 }>
export type VueTemplateIfBranch = VueTemplateIf['branches'][number]
export type VueTemplateFor = Extract<VueTemplateChild, { type: 11 }>
export type VueTemplateNode = VueTemplateRoot | VueTemplateChild | VueTemplateIfBranch | VueTemplateExpression

export interface VueExpressionSource {
  content?: string
  loc?: { source: string }
}

export function getSimpleVueExpression(expression: VueExpressionSource | undefined): string | undefined {
  return expression?.content
}
