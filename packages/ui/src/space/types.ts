export interface SpaceProps {
  size?: number | 'small' | 'medium' | 'large'
  vertical?: boolean
  reverse?: boolean
  align?: '' | 'start' | 'end' | 'center' | 'baseline' | 'stretch'
  wrap?: boolean
  justify?: 'start' | 'end' | 'center' | 'space-between' | 'space-around' | 'space-evenly'
}
