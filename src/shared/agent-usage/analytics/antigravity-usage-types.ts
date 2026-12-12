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

export type AntigravityUsageRange = TokenUsageRange
export type AntigravityUsageScope = TokenUsageScope
export type AntigravityUsageBreakdownKind = TokenUsageBreakdownKind
export type AntigravityUsageSnapshot = TokenUsageSnapshot<'hasAnyAntigravityData'>
export type AntigravityUsageScanState = TokenUsageScanState &
  Record<'hasAnyAntigravityData', boolean>
export type AntigravityUsageSummary = TokenUsageSummary & Record<'hasAnyAntigravityData', boolean>
export type AntigravityUsageBreakdownRow = TokenUsageBreakdownRow
export type AntigravityUsageSessionRow = TokenUsageSessionRow
export type AntigravityUsageDailyPoint = TokenUsageDailyPoint
