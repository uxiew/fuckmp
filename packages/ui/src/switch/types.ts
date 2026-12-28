export type SwitchSize = 'small' | 'medium' | 'large'

export interface SwitchProps {
  disabled?: boolean
  loading?: boolean
  round?: boolean
  size?: SwitchSize
}
