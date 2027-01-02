export type DshUsageScope = 'orca' | 'all'
export type DshUsageRange = '7d' | '30d' | '90d' | 'all'
export type DshUsageBreakdownKind = 'model' | 'project'

export type DshUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyDshData: boolean
}

type DshUsageTokenTotals = {
  inputTokens: number
  /** Cache reads and writes are disjoint subsets of inputTokens. */
  cachedInputTokens: number
  outputTokens: number
  cacheCreationTokens: number
  estimatedCostUsd: null
  totalTokens: number
}

export type DshUsageSummary = DshUsageTokenTotals & {
  scope: DshUsageScope
  range: DshUsageRange
  rangeStartDay?: string | null
  sessions: number
  events: number
  topModel: string | null
  topProject: string | null
  hasAnyDshData: boolean
}

export type DshUsageDailyPoint = DshUsageTokenTotals & { day: string }

export type DshUsageBreakdownRow = DshUsageTokenTotals & {
  key: string
  label: string
  sessions: number
  events: number
}

export type DshUsageSessionRow = DshUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type DshUsageSnapshot = {
  scanState: DshUsageScanState
  summary: DshUsageSummary
  daily: DshUsageDailyPoint[]
  modelBreakdown: DshUsageBreakdownRow[]
  projectBreakdown: DshUsageBreakdownRow[]
  recentSessions: DshUsageSessionRow[]
}
