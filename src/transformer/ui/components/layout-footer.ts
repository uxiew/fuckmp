import type { InlineUiComponent } from '../contract.js'
import { layoutRegion } from '../layout-primitives.js'

export const layoutFooter = {
  kind: 'inline',
  ...layoutRegion('fmp-ui-layout-footer', 'flex: 0 0 auto;')
} satisfies InlineUiComponent
