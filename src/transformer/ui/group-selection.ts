import type { TransformContext } from '@/types/index.js'
import type { TemplateTransformResult } from '../template-transformer.js'
import type { InlineUiComponent } from './contract.js'

export interface UiSelection {
  channel: string
  match: NonNullable<InlineUiComponent['selection']>['match']
  expression: string
}

export function selectionChecked(
  selection: UiSelection, value: string, result: TemplateTransformResult, context: TransformContext
): string {
  if (selection.match === 'equals') return `${selection.expression} === ${value}`
  const modules = context.templateWxsModules
  let module = result.uiCheckboxModule
  if (!module) {
    module = 'fmpUiSelection'
    for (let i = 2; modules?.has(module); i++) module = `fmpUiSelection${i}`
    result.uiCheckboxModule = module
  }
  return `${module}.contains(${selection.expression}, ${value})`
}

export function renderCheckboxSelectionWxs(module: string): string {
  return `<wxs module="${module}">
function contains(values, value) {
  if (!values || typeof values === 'string') return false;
  for (var i = 0; i < values.length; i++) {
    if (values[i] === value) return true;
  }
  return false;
}
module.exports = { contains: contains };
</wxs>\n`
}
