export type MistralVibeUsageScope = 'orca' | 'all'
export type MistralVibeUsageRange = '7d' | '30d' | '90d' | 'all'
export type MistralVibeUsageBreakdownKind = 'model' | 'project'

export type MistralVibeUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyMistralVibeData: boolean
}

/** The subtotal at current local rates, or null when none of the tokens has a known price. */
export type VibeCostEstimate = { estimatedCostUsd: number | null; unpricedTokens: number }

type MistralVibeUsageTokenTotals = VibeCostEstimate & {
  inputTokens: number
  /** Subset of `inputTokens`, as MistralVibe reports it. */
  cachedInputTokens: number
  outputTokens: number
  /** Subset of `outputTokens`, as MistralVibe reports it. */
  reasoningOutputTokens: number
  totalTokens: number
}

export type MistralVibeUsageSummary = MistralVibeUsageTokenTotals & {
  scope: MistralVibeUsageScope
  range: MistralVibeUsageRange
  sessions: number
  events: number
  topModel: string | null
  topProject: string | null
  hasAnyMistralVibeData: boolean
}

export type MistralVibeUsageDailyPoint = MistralVibeUsageTokenTotals & { day: string }

export type MistralVibeUsageBreakdownRow = MistralVibeUsageTokenTotals & {
  key: string
  label: string
  sessions: number
  events: number
}

export type MistralVibeUsageSessionRow = MistralVibeUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type MistralVibeUsageSnapshot = {
  scanState: MistralVibeUsageScanState
  summary: MistralVibeUsageSummary
  daily: MistralVibeUsageDailyPoint[]
  modelBreakdown: MistralVibeUsageBreakdownRow[]
  projectBreakdown: MistralVibeUsageBreakdownRow[]
  recentSessions: MistralVibeUsageSessionRow[]
}
