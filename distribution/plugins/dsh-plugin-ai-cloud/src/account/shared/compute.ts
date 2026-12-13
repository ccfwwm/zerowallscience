/** User preferences and outstanding balance. Credentials are Host-only. */
export interface ComputePreferences {
  enabled: boolean
  order_alert: number
  daily_alert: number
  warn_low: boolean
  warn_limit: boolean
  show_summary: boolean
  outstanding: number
}
