export type AvatarSize = 'small' | 'medium' | 'large' | number

export interface AvatarProps {
  src?: string
  size?: AvatarSize
  round?: boolean
  color?: string
}
