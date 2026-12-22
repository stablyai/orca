import type { TokenUsageSnapshot } from './token-usage-types'

export type {
  TokenUsageScope as MuseUsageScope,
  TokenUsageRange as MuseUsageRange,
  TokenUsageBreakdownKind as MuseUsageBreakdownKind,
  TokenUsageDailyPoint as MuseUsageDailyPoint
} from './token-usage-types'

export type MuseUsageSnapshot = TokenUsageSnapshot<'hasAnyMuseData'>
export type MuseUsageScanState = MuseUsageSnapshot['scanState']
export type MuseUsageSummary = MuseUsageSnapshot['summary']
