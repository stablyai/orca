export type StatusBarUsageMode = 'verbose' | 'compact'

export const USAGE_QUOTA_WINDOWS = ['auto', '5h', 'weekly'] as const
export type UsageQuotaWindow = (typeof USAGE_QUOTA_WINDOWS)[number]

export function normalizeUsageQuotaWindow(value: unknown): UsageQuotaWindow {
  return value === '5h' || value === 'weekly' ? value : 'auto'
}

export const DEFAULT_STATUS_BAR_USAGE_MODE: StatusBarUsageMode = 'compact'

export function normalizeStatusBarUsageMode(value: unknown): StatusBarUsageMode {
  return value === 'verbose' || value === 'compact' ? value : DEFAULT_STATUS_BAR_USAGE_MODE
}
