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
export type AntigravityUsageCoverage = {
  logSessions: number
  conflicts: number
  undated: number
}
export type AntigravityUsageSnapshot = TokenUsageSnapshot<'hasAnyAntigravityData'> & {
  scanState: AntigravityUsageScanState
  summary: AntigravityUsageSummary
}
export type AntigravityUsageScanState = TokenUsageScanState &
  Record<'hasAnyAntigravityData', boolean> & { coverage?: AntigravityUsageCoverage }
export type AntigravityUsageSummary = TokenUsageSummary &
  Record<'hasAnyAntigravityData', boolean> & {
    reasoningIncomplete?: boolean
  }
export type AntigravityUsageBreakdownRow = TokenUsageBreakdownRow
export type AntigravityUsageSessionRow = TokenUsageSessionRow
export type AntigravityUsageDailyPoint = TokenUsageDailyPoint
