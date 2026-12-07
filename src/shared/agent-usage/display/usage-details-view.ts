export type UsageDetailsView = 'ring' | 'trend' | 'pace'

export const DEFAULT_USAGE_DETAILS_VIEW: UsageDetailsView = 'ring'

export function normalizeUsageDetailsView(value: unknown): UsageDetailsView {
  if (value === 'trend' || value === 'pace' || value === 'ring') {
    return value
  }
  return DEFAULT_USAGE_DETAILS_VIEW
}
