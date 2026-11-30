import type { InlineUiComponent } from '../contract.js'
import { flexProps, flexRoot, flexWxss, spacing } from '../layout-primitives.js'

const className = 'fmp-ui-space'

export const space = {
  kind: 'inline',
  props: {
    ...flexProps,
    direction: { type: 'string', values: ['horizontal', 'vertical'], default: 'horizontal' },
    size: { ...spacing, default: 'medium' },
    gap: spacing
  },
  root: flexRoot(className, { prop: 'direction', to: 'class', values: { vertical: `${className}-vertical` } }, 'size'),
  wxss: flexWxss(className)
} satisfies InlineUiComponent
