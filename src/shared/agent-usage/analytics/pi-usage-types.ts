export type PiUsageScope = 'orca' | 'all'
export type PiUsageRange = '7d' | '30d' | '90d' | 'all'
export type PiUsageBreakdownKind = 'model' | 'project'

export type PiUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyPiData: boolean
}

type PiUsageTokenTotals = {
  /** Cache-inclusive, as Pi reports input without its cached reads and writes. */
  inputTokens: number
  /** Subset of `inputTokens`. */
  cachedInputTokens: number
  outputTokens: number
  /** Subset of `outputTokens`. */
  reasoningOutputTokens: number
  totalTokens: number
}

type PiUsageCostTotals = {
  /** Responses priced from Pi's own model catalog; null when nothing in range was priced. */
  estimatedCostUsd: number | null
  /** Responses Pi could not price, so the cost is a lower bound. */
  unpricedEvents: number
}

export type PiUsageSummary = PiUsageTokenTotals &
  PiUsageCostTotals & {
    scope: PiUsageScope
    range: PiUsageRange
    rangeStartDay?: string | null
    sessions: number
    events: number
    topModel: string | null
    topProject: string | null
    hasAnyPiData: boolean
  }

export type PiUsageDailyPoint = PiUsageTokenTotals & PiUsageCostTotals & { day: string }

export type PiUsageBreakdownRow = PiUsageTokenTotals &
  PiUsageCostTotals & {
    key: string
    label: string
    sessions: number
    events: number
  }

export type PiUsageSessionRow = PiUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type PiUsageSnapshot = {
  scanState: PiUsageScanState
  summary: PiUsageSummary
  daily: PiUsageDailyPoint[]
  modelBreakdown: PiUsageBreakdownRow[]
  projectBreakdown: PiUsageBreakdownRow[]
  recentSessions: PiUsageSessionRow[]
}
