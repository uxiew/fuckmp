import type { InlineUiComponent } from '../contract.js'
import { layoutRegion } from '../layout-primitives.js'

export const layoutHeader = {
  kind: 'inline',
  ...layoutRegion('fmp-ui-layout-header', 'flex: 0 0 auto;')
} satisfies InlineUiComponent
