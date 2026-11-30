import type { InlineUiComponent } from '../contract.js'
import { layoutRegion } from '../layout-primitives.js'

export const layout = {
  kind: 'inline',
  ...layoutRegion('fmp-ui-layout', 'flex: 1 1 auto;', 'display: flex; flex-direction: column; height: 100%;')
} satisfies InlineUiComponent
