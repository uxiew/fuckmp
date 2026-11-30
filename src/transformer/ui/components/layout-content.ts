import type { InlineUiComponent } from '../contract.js'
import { layoutRegion } from '../layout-primitives.js'

export const layoutContent = {
  kind: 'inline',
  ...layoutRegion('fmp-ui-layout-content', 'flex: 1 1 auto;')
} satisfies InlineUiComponent
