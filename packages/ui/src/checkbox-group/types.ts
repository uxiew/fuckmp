import type { Ref } from 'vue'
import type { CheckboxValue } from '../checkbox/types'

export interface CheckboxGroupProps {
  disabled?: boolean
}

export interface CheckboxGroupContext {
  value: Readonly<Ref<CheckboxValue[]>>
  disabled: Readonly<Ref<boolean>>
  toggle: (item: CheckboxValue, checked: boolean) => void
}
