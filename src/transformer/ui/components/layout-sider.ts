import type { InlineUiComponent } from '../contract.js'
import { layoutRegion } from '../layout-primitives.js'

export const layoutSider = {
  kind: 'inline',
  ...layoutRegion('fmp-ui-layout-sider', 'flex: 0 0 auto;')
} satisfies InlineUiComponent
