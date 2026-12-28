export type ButtonType = 'default' | 'tertiary' | 'primary' | 'info' | 'success' | 'warning' | 'error'
export type ButtonSize = 'tiny' | 'small' | 'medium' | 'large'

export interface ButtonProps {
  type?: ButtonType
  size?: ButtonSize
  round?: boolean
  circle?: boolean
  dashed?: boolean
  ghost?: boolean
  text?: boolean
  block?: boolean
  disabled?: boolean
  loading?: boolean
}
