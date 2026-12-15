export type AntigravityUsageScope = 'orca' | 'all'
export type AntigravityUsageRange = '7d' | '30d' | '90d' | 'all'
export type AntigravityUsageBreakdownKind = 'model' | 'project'

export type AntigravityUsageCoverage = {
  unavailable: number
  undated: number
}
export type AntigravityUsageScanState = {
  hasAnyAntigravityData: boolean
  coverage?: AntigravityUsageCoverage
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
}

type AntigravityUsageTokenTotals = {
  inputTokens: number
  /** Subset of `inputTokens`, including cache reads. */
  cachedInputTokens: number
  outputTokens: number
  /** Reasoning tokens are already included in `outputTokens`. */
  reasoningOutputTokens: number
  totalTokens: number
}

export type AntigravityUsageSummary = AntigravityUsageTokenTotals & {
  hasAnyAntigravityData: boolean
  reasoningIncomplete?: boolean
  scope: AntigravityUsageScope
  range: AntigravityUsageRange
  sessions: number
  events: number
  topModel: string | null
  topProject: string | null
}

export type AntigravityUsageDailyPoint = AntigravityUsageTokenTotals & { day: string }

export type AntigravityUsageBreakdownRow = AntigravityUsageTokenTotals & {
  key: string
  label: string
  sessions: number
  events: number
}

export type AntigravityUsageSessionRow = AntigravityUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type AntigravityUsageSnapshot = {
  scanState: AntigravityUsageScanState
  summary: AntigravityUsageSummary
  daily: AntigravityUsageDailyPoint[]
  modelBreakdown: AntigravityUsageBreakdownRow[]
  projectBreakdown: AntigravityUsageBreakdownRow[]
  recentSessions: AntigravityUsageSessionRow[]
}
