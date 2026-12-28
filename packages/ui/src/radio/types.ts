export type RadioValue = string | number | boolean
export type RadioSize = 'small' | 'medium' | 'large'

export interface RadioProps {
  value?: RadioValue
  label?: string
  disabled?: boolean
  size?: RadioSize
}
