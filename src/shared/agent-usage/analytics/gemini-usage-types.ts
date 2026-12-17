export type GeminiUsageTotals = {
  input: number
  cached: number
  output: number
  reasoning: number
  total: number
  requests: number
  costUsd: number
  unpricedRequests: number
}

export type GeminiUsageSource = 'orca' | 'cli' | 'desktop'

export type GeminiUsageSnapshot = {
  scannedAt: number
  incompleteDatabases: number
  totals: GeminiUsageTotals
  daily: (GeminiUsageTotals & { day: string })[]
  models: (GeminiUsageTotals & { model: string })[]
  sources: (GeminiUsageTotals & { source: GeminiUsageSource })[]
}
