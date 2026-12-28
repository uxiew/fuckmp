import type { File } from '@babel/types'
import type { TransformContext } from '@/types/index.js'
import { isMiniprogramNativeComponentTag } from '@/parser/template-parser-utils.js'
import { toKebabCase } from '../vue-template-node-basic-utils.js'
import { UI_IMPORT, type UiComponent } from './contract.js'
import { text } from './components/text.js'
import { divider } from './components/divider.js'
import { tag } from './components/tag.js'
import { card } from './components/card.js'
import { cell } from './components/cell.js'
import { gridRow } from './components/grid-row.js'
import { gridCol } from './components/grid-col.js'
import { icon } from './components/icon.js'
import { space } from './components/space.js'
import { flex } from './components/flex.js'
import { layout } from './components/layout.js'
import { layoutHeader } from './components/layout-header.js'
import { layoutContent } from './components/layout-content.js'
import { layoutFooter } from './components/layout-footer.js'
import { layoutSider } from './components/layout-sider.js'
import { button } from './components/button.js'
import { input } from './components/input.js'
import { textarea } from './components/textarea.js'
import { switchControl } from './components/switch.js'
import { checkbox } from './components/checkbox.js'
import { checkboxGroup } from './components/checkbox-group.js'
import { radio } from './components/radio.js'
import { radioGroup } from './components/radio-group.js'

const components: ReadonlyMap<string, UiComponent> = new Map<string, UiComponent>([
  ['Text', text],
  ['Divider', divider],
  ['Tag', tag],
  ['Card', card],
  ['Cell', cell],
  ['GridRow', gridRow],
  ['GridCol', gridCol],
  ['Icon', icon],
  ['Space', space],
  ['Flex', flex],
  ['Layout', layout],
  ['LayoutHeader', layoutHeader],
  ['LayoutContent', layoutContent],
  ['LayoutFooter', layoutFooter],
  ['LayoutSider', layoutSider],
  ['Button', button],
  ['Input', input],
  ['Textarea', textarea],
  ['Switch', switchControl],
  ['Checkbox', checkbox],
  ['CheckboxGroup', checkboxGroup],
  ['Radio', radio],
  ['RadioGroup', radioGroup]
])

/** 已冻结的内置虚拟 `fuckmp/ui` 组件名集合（禁止在此新增组件，新组件请统一放入 `packages/ui`）。 */
export const FROZEN_BUILTIN_UI_COMPONENT_NAMES: readonly string[] = Object.freeze([
  ...components.keys()
])

export function collectUiBindings(ast: File): Map<string, UiComponent | null> {
  const bindings = new Map<string, UiComponent | null>()
  for (const node of ast?.program?.body ?? []) {
    if (node.type !== 'ImportDeclaration' || node.source.value !== UI_IMPORT || node.importKind === 'type') continue
    for (const spec of node.specifiers) {
      if (spec.type === 'ImportSpecifier' && spec.importKind === 'type') continue
      const imported = spec.type === 'ImportSpecifier'
        ? (spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value)
        : ''
      bindings.set(spec.local.name, components.get(imported) ?? null)
    }
  }
  return bindings
}

export function resolveUiTag(tag: string, context: TransformContext): UiComponent | null | undefined {
  if (!context.uiBindings || isMiniprogramNativeComponentTag(tag) || context.components.has(tag)) return
  const direct = context.uiBindings.get(tag)
  if (direct !== undefined) return direct
  if (tag !== toKebabCase(tag)) return
  for (const name of context.components.keys()) {
    if (toKebabCase(name) === tag) return
  }
  for (const [name, component] of context.uiBindings) {
    if (toKebabCase(name) === tag) return component
  }
  return undefined
}
