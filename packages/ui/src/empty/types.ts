export type EmptySize = 'tiny' | 'small' | 'medium' | 'large' | 'huge'

export interface EmptyProps {
  description?: string
  showDescription?: boolean
  showIcon?: boolean
  size?: EmptySize
}
