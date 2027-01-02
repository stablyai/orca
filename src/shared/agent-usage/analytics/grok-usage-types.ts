export type GrokUsageScope = 'orca' | 'all'
export type GrokUsageRange = '7d' | '30d' | '90d' | 'all'
export type GrokUsageBreakdownKind = 'model' | 'project'

export type GrokUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyGrokData: boolean
}

export type GrokUsageTokenTotals = {
  inputTokens: number
  /** Cache reads and writes are included in inputTokens. */
  cachedInputTokens: number
  cacheCreationTokens: number
  outputTokens: number
  /** Subset of `outputTokens`, as Grok reports it. */
  reasoningOutputTokens: number
  /** Older Grok turns may only supply this total. */
  totalTokens: number
}

export type GrokUsageSummary = GrokUsageTokenTotals & {
  scope: GrokUsageScope
  range: GrokUsageRange
  rangeStartDay?: string | null
  sessions: number
  events: number
  topModel: string | null
  topProject: string | null
  hasAnyGrokData: boolean
}

export type GrokUsageDailyPoint = GrokUsageTokenTotals & { day: string }

export type GrokUsageBreakdownRow = GrokUsageTokenTotals & {
  key: string
  label: string
  sessions: number
  events: number
}

export type GrokUsageSessionRow = GrokUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type GrokUsageSnapshot = {
  scanState: GrokUsageScanState
  summary: GrokUsageSummary
  daily: GrokUsageDailyPoint[]
  modelBreakdown: GrokUsageBreakdownRow[]
  projectBreakdown: GrokUsageBreakdownRow[]
  recentSessions: GrokUsageSessionRow[]
}
