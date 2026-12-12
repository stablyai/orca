export type QwenUsageScope = 'orca' | 'all'
export type QwenUsageRange = '7d' | '30d' | '90d' | 'all'
export type QwenUsageBreakdownKind = 'model' | 'project'

export type QwenUsageScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
  hasAnyQwenData: boolean
  /** Set only by the renderer when an older remote host has no Qwen provider; hosts never send it. */
  hostUnsupported?: boolean
}

type QwenUsageTokenTotals = {
  inputTokens: number
  /** Subset of `inputTokens`, as Qwen reports it via `cachedTokens`. */
  cachedInputTokens: number
  outputTokens: number
  /** Subset of `outputTokens`, from Qwen `thoughtsTokens`. */
  reasoningOutputTokens: number
  totalTokens: number
}

export type QwenUsageSummary = QwenUsageTokenTotals & {
  scope: QwenUsageScope
  range: QwenUsageRange
  sessions: number
  events: number
  /** DashScope / QwenCloud International list-price estimate; not subscription billing. */
  estimatedCostUsd: number | null
  /** A daily row carried a model name that `MODEL_PRICING` has no entry for. */
  hasUnpricedModels: boolean
  topModel: string | null
  topProject: string | null
  hasAnyQwenData: boolean
}

export type QwenUsageDailyPoint = QwenUsageTokenTotals & { day: string }

export type QwenUsageBreakdownRow = QwenUsageTokenTotals & {
  key: string
  label: string
  sessions: number
  events: number
  /** Model rows get an API-equivalent estimate; project rows stay null (pricing is model-based). */
  estimatedCostUsd: number | null
}

export type QwenUsageSessionRow = QwenUsageTokenTotals & {
  sessionId: string
  lastActiveAt: string
  durationMinutes: number
  projectLabel: string
  model: string | null
  events: number
}

export type QwenUsageSnapshot = {
  scanState: QwenUsageScanState
  summary: QwenUsageSummary
  daily: QwenUsageDailyPoint[]
  modelBreakdown: QwenUsageBreakdownRow[]
  projectBreakdown: QwenUsageBreakdownRow[]
  recentSessions: QwenUsageSessionRow[]
}
