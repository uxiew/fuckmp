export type ProgressStatus = 'default' | 'success' | 'error' | 'warning' | 'info'

export interface ProgressProps {
  percentage?: number
  status?: ProgressStatus
  showIndicator?: boolean
  height?: number
}
