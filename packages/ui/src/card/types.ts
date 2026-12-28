export type CardSize = 'small' | 'medium' | 'large' | 'huge'

export interface CardProps {
  title?: string
  size?: CardSize
  bordered?: boolean
  embedded?: boolean
  closable?: boolean
}
