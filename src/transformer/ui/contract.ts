export type UiValue = string | number | boolean

export type UiProp =
  | { type: 'string'; default?: string; values?: readonly string[] }
  | { type: 'number'; default?: number; min?: number; max?: number; integer?: boolean }
  | { type: 'boolean'; default?: boolean }

export type UiMapping =
  | { prop: string; to: 'attr'; name: string }
  | { prop: string; to: 'class'; values: Readonly<Record<string, string>> }
  | { prop: string; to: 'style'; name: string; unit?: string; multiply?: number; divide?: number }

export interface UiNode {
  tag: string
  className?: string
  attrs?: Readonly<Record<string, string>>
  map?: readonly UiMapping[]
  when?: { prop: string; not?: boolean }
  children?: readonly (UiNode | { slot: string })[]
}

interface UiBase {
  wxss?: string
  events?: Readonly<Record<string, string>>
  props?: Readonly<Record<string, UiProp>>
}

export interface InlineUiComponent extends UiBase {
  kind: 'inline'
  root: UiNode
}

export interface NativeUiComponent extends UiBase {
  kind: 'native'
  tag: `fmp-ui-${string}`
  source: `${string}.vue`
  root?: Pick<UiNode, 'attrs' | 'className' | 'map'>
  slots?: readonly string[]
}

export type UiComponent = InlineUiComponent | NativeUiComponent
export const UI_IMPORT = 'fuckmp/ui'
