export type CopilotUsageScope = 'orca' | 'all'
export type CopilotUsageRange = '7d' | '30d' | '90d' | 'all'
export type CopilotUsageBreakdownKind = 'model' | 'project'

export type CopilotUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyCopilotData: boolean
}

type CopilotUsageTokenTotals = {
  inputTokens: number
  /** Subset of `inputTokens`, as Copilot CLI reports it. */
  cachedInputTokens: number
  outputTokens: number
  /** Subset of `outputTokens`, as Copilot CLI reports it. */
  reasoningOutputTokens: number
  totalTokens: number
}

export type CopilotUsageSummary = CopilotUsageTokenTotals & {
  scope: CopilotUsageScope
  range: CopilotUsageRange
  rangeStartDay?: string | null
  sessions: number
  events: number
  topModel: string | null
  topProject: string | null
  hasAnyCopilotData: boolean
}

export type CopilotUsageDailyPoint = CopilotUsageTokenTotals & { day: string }

export type CopilotUsageBreakdownRow = CopilotUsageTokenTotals & {
  key: string
  label: string
  sessions: number
  events: number
}

export type CopilotUsageSessionRow = CopilotUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type CopilotUsageSnapshot = {
  scanState: CopilotUsageScanState
  summary: CopilotUsageSummary
  daily: CopilotUsageDailyPoint[]
  modelBreakdown: CopilotUsageBreakdownRow[]
  projectBreakdown: CopilotUsageBreakdownRow[]
  recentSessions: CopilotUsageSessionRow[]
}
