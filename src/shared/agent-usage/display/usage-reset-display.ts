/** How a quota reset reads: time left ("resets in 3h"), or its local date and time. */
export type UsageResetDisplay = 'countdown' | 'dateTime'

export const DEFAULT_USAGE_RESET_DISPLAY: UsageResetDisplay = 'countdown'

export function normalizeUsageResetDisplay(value: unknown): UsageResetDisplay {
  return value === 'countdown' || value === 'dateTime' ? value : DEFAULT_USAGE_RESET_DISPLAY
}
