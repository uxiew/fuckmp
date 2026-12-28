export type TagType = 'default' | 'primary' | 'info' | 'success' | 'warning' | 'error'
export type TagSize = 'tiny' | 'small' | 'medium' | 'large'

export interface TagProps {
  type?: TagType
  size?: TagSize
  round?: boolean
  bordered?: boolean
  closable?: boolean
  disabled?: boolean
  checkable?: boolean
}
