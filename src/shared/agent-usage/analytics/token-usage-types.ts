export type TokenUsageScope = 'orca' | 'all'
export type TokenUsageRange = '7d' | '30d' | '90d' | 'all'
export type TokenUsageBreakdownKind = 'model' | 'project'

export type TokenUsageScanState<DataPresenceKey extends string> = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
} & Record<DataPresenceKey, boolean>

export type TokenUsageTotals = {
  inputTokens: number
  /** Subset of `inputTokens`. */
  cachedInputTokens: number
  outputTokens: number
  /** Subset of `outputTokens`. */
  reasoningOutputTokens: number
  totalTokens: number
}

export type TokenUsageSummary = TokenUsageTotals & {
  scope: TokenUsageScope
  range: TokenUsageRange
  rangeStartDay?: string | null
  sessions: number
  events: number
  topModel: string | null
  topProject: string | null
}

export type TokenUsageDailyPoint = TokenUsageTotals & { day: string }

export type TokenUsageBreakdownRow = TokenUsageTotals & {
  key: string
  label: string
  sessions: number
  events: number
}

export type TokenUsageSessionRow = TokenUsageTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type TokenUsageSnapshot<DataPresenceKey extends string> = {
  scanState: TokenUsageScanState<DataPresenceKey>
  summary: TokenUsageSummary & Record<DataPresenceKey, boolean>
  daily: TokenUsageDailyPoint[]
  modelBreakdown: TokenUsageBreakdownRow[]
  projectBreakdown: TokenUsageBreakdownRow[]
  recentSessions: TokenUsageSessionRow[]
}
