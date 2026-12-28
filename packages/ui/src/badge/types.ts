export type BadgeType = 'default' | 'success' | 'error' | 'warning' | 'info'

export interface BadgeProps {
  value?: string | number
  max?: number
  dot?: boolean
  show?: boolean
  showZero?: boolean
  type?: BadgeType
}
