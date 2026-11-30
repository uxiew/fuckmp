import type { InlineUiComponent } from '../contract.js'
import { flexProps, flexRoot, flexWxss, spacing } from '../layout-primitives.js'

const className = 'fmp-ui-flex'

export const flex = {
  kind: 'inline',
  props: {
    ...flexProps,
    vertical: { type: 'boolean', default: false },
    gap: { ...spacing, default: 'medium' }
  },
  root: flexRoot(className, { prop: 'vertical', to: 'class', values: { true: `${className}-vertical` } }),
  wxss: flexWxss(className)
} satisfies InlineUiComponent
