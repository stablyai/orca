export type TokenUsageScope = 'orca' | 'all'
export type TokenUsageRange = '7d' | '30d' | '90d' | 'all'
export type TokenUsageBreakdownKind = 'model' | 'project'

export type TokenUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
}

type TokenUsageTokenTotals = {
  inputTokens: number
  /** Subset of `inputTokens`, including cache reads. */
  cachedInputTokens: number
  outputTokens: number
  /** Reasoning tokens are already included in `outputTokens`. */
  reasoningOutputTokens: number
  totalTokens: number
}

export type TokenUsageSummary = TokenUsageTokenTotals & {
  scope: TokenUsageScope
  range: TokenUsageRange
  sessions: number
  events: number
  topModel: string | null
  topProject: string | null
}

export type TokenUsageDailyPoint = TokenUsageTokenTotals & { day: string }

export type TokenUsageBreakdownRow = TokenUsageTokenTotals & {
  key: string
  label: string
  sessions: number
  events: number
}

export type TokenUsageSessionRow = TokenUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type TokenUsageSnapshot<Key extends string> = {
  scanState: TokenUsageScanState & Record<Key, boolean>
  summary: TokenUsageSummary & Record<Key, boolean>
  daily: TokenUsageDailyPoint[]
  modelBreakdown: TokenUsageBreakdownRow[]
  projectBreakdown: TokenUsageBreakdownRow[]
  recentSessions: TokenUsageSessionRow[]
}
