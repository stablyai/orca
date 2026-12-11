import type {
  TokenUsageRange,
  TokenUsageScope,
  TokenUsageBreakdownKind,
  TokenUsageSnapshot,
  TokenUsageScanState,
  TokenUsageSummary,
  TokenUsageBreakdownRow,
  TokenUsageSessionRow,
  TokenUsageDailyPoint
} from './token-usage-types'

export type MuseUsageRange = TokenUsageRange
export type MuseUsageScope = TokenUsageScope
export type MuseUsageBreakdownKind = TokenUsageBreakdownKind
export type MuseUsageSnapshot = TokenUsageSnapshot<'hasAnyMuseData'>
export type MuseUsageScanState = TokenUsageScanState & Record<'hasAnyMuseData', boolean>
export type MuseUsageSummary = TokenUsageSummary & Record<'hasAnyMuseData', boolean>
export type MuseUsageBreakdownRow = TokenUsageBreakdownRow
export type MuseUsageSessionRow = TokenUsageSessionRow
export type MuseUsageDailyPoint = TokenUsageDailyPoint
