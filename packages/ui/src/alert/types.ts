export type AlertType = 'default' | 'info' | 'success' | 'warning' | 'error'

export interface AlertProps {
  title?: string
  type?: AlertType
  closable?: boolean
  bordered?: boolean
  showIcon?: boolean
}
