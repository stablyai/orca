export type OmpUsageScope = 'orca' | 'all'
export type OmpUsageRange = '7d' | '30d' | '90d' | 'all'
export type OmpUsageBreakdownKind = 'model' | 'project'

export type OmpUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyOmpData: boolean
}

export type OmpUsageSummary = {
  scope: OmpUsageScope
  range: OmpUsageRange
  rangeStartDay?: string | null
  sessions: number
  events: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  estimatedCostUsd: number | null
  /** Calls whose log recorded no cost; nonzero means estimatedCostUsd is a partial subtotal. */
  unpricedEvents: number
  topModel: string | null
  topProject: string | null
  hasAnyOmpData: boolean
}

export type OmpUsageDailyPoint = {
  day: string
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type OmpUsageBreakdownRow = {
  key: string
  label: string
  sessions: number
  events: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  estimatedCostUsd: number | null
}

export type OmpUsageSessionRow = {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type OmpUsageSnapshot = {
  scanState: OmpUsageScanState
  summary: OmpUsageSummary
  daily: OmpUsageDailyPoint[]
  modelBreakdown: OmpUsageBreakdownRow[]
  projectBreakdown: OmpUsageBreakdownRow[]
  recentSessions: OmpUsageSessionRow[]
}
