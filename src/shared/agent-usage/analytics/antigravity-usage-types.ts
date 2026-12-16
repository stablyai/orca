import type { MuseUsageScanState, MuseUsageSnapshot, MuseUsageSummary } from './muse-usage-types'

// Antigravity transcripts carry the same token shape Muse reports; only the data flag differs.
type AntigravityPresence<T> = Omit<T, 'hasAnyMuseData'> & { hasAnyAntigravityData: boolean }

export type {
  MuseUsageBreakdownKind as AntigravityUsageBreakdownKind,
  MuseUsageDailyPoint as AntigravityUsageDailyPoint,
  MuseUsageRange as AntigravityUsageRange,
  MuseUsageScope as AntigravityUsageScope
} from './muse-usage-types'
export type AntigravityUsageScanState = AntigravityPresence<MuseUsageScanState>
export type AntigravityUsageSummary = AntigravityPresence<MuseUsageSummary>
export type AntigravityUsageSnapshot = Omit<MuseUsageSnapshot, 'scanState' | 'summary'> & {
  scanState: AntigravityUsageScanState
  summary: AntigravityUsageSummary
}
