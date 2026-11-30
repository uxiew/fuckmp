import type { Ref } from 'vue'

export interface CheckboxGroupProps {
  disabled?: boolean
}

export interface CheckboxGroupContext {
  value: Readonly<Ref<string[]>>
  disabled: Readonly<Ref<boolean>>
  toggle: (item: string, checked: boolean) => void
}
