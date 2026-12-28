import { isMuseUsageNotReported } from './usage-waiting-for-cli'
import type { UsageCopyTranslate } from './usage-copy-translate'

/** Dates a kept figure that is not from the current window; null for a current reading. */
export function getEarlierReadingLabel(
  p: {
    provider: string
    weekly: unknown
    updatedAt: number
    usageMetadata?: { failureKind?: string }
  },
  t: UsageCopyTranslate,
  intlLocale: string
): string | null {
  if (!isMuseUsageNotReported(p) || !p.weekly) {
    return null
  }
  return t(
    'auto.components.status.bar.UsageRosterPanel.earlierReading',
    'Earlier reading from {{time}}',
    {
      time: new Date(p.updatedAt).toLocaleString(intlLocale, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      })
    }
  )
}
