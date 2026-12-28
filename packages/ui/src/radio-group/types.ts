import type { Ref } from 'vue'
import type { RadioValue } from '../radio/types'

export interface RadioGroupProps {
  disabled?: boolean
}

export interface RadioGroupContext {
  value: Readonly<Ref<RadioValue | null>>
  disabled: Readonly<Ref<boolean>>
  select: (item: RadioValue) => void
}
