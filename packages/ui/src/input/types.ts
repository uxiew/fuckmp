export type InputSize = 'tiny' | 'small' | 'medium' | 'large'
export type InputType = 'text' | 'password' | 'textarea'
export type InputStatus = 'success' | 'warning' | 'error'

export interface InputProps {
  placeholder?: string
  disabled?: boolean
  readonly?: boolean
  clearable?: boolean
  round?: boolean
  size?: InputSize
  type?: InputType
  status?: InputStatus
  maxlength?: number
  showCount?: boolean
}
