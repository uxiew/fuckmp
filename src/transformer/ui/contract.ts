export type UiValue = string | number | boolean | readonly string[]
export type UiSpacingPair = readonly [number, number]

export type UiProp =
  | { type: 'string'; default?: string; values?: readonly string[] }
  | { type: 'number'; default?: number; min?: number; max?: number; integer?: boolean }
  | { type: 'boolean'; default?: boolean; unsupported?: true }
  | { type: 'length'; default?: number | string }
  | { type: 'spacing'; default?: string | number; presets: Readonly<Record<string, UiSpacingPair>> }
  | { type: 'string-array'; default?: readonly string[] }

export type UiMapping =
  | { prop: string; to: 'attr'; name: string }
  | { prop: string; to: 'class'; values: Readonly<Record<string, string>> }
  | { prop: string; to: 'style'; name: string; unit?: string; multiply?: number; divide?: number;
      fallbackProp?: string; axis?: 0 | 1 }

export interface UiNode {
  tag: string
  className?: string
  attrs?: Readonly<Record<string, string>>
  map?: readonly UiMapping[]
  when?: { prop: string; not?: boolean }
  whenSlot?: { name: string; not?: boolean }
  text?: string
  events?: Readonly<Record<string, string>>
  children?: readonly (UiNode | { slot: string; itemClass?: string })[]
}

interface UiBase {
  wxss?: string
  events?: Readonly<Record<string, string>>
  props?: Readonly<Record<string, UiProp>>
}

export interface InlineUiComponent extends UiBase {
  kind: 'inline'
  root: UiNode
  selection?: { channel: string; modelProp: string; match: 'equals' | 'includes' }
  selectionItem?: { channel: string; valueProp: string; stateProp: string }
  modelWrite?: {
    event: string
    attribute?: string
    source: { prop: string } | { constant: UiValue | null } | { indexInto: string }
  }
}

export interface NativeUiComponent extends UiBase {
  kind: 'native'
  tag: `fmp-ui-${string}`
  source: `${string}.vue`
  root?: Pick<UiNode, 'attrs' | 'className' | 'map'>
  slots?: readonly string[]
}

export type UiComponent = InlineUiComponent | NativeUiComponent
/**
 * 编译器内置虚拟 UI 模块导入标识（已冻结，仅维持既有 23 个基础原语向后兼容）。
 * 新组件与新视觉特性统一在独立 SFC 组件包 `packages/ui`（`fuckmp-ui`）中演进。
 */
export const UI_IMPORT = 'fuckmp/ui'
