export type UsageDetailsView = 'ring' | 'trend' | 'pace'

export const DEFAULT_USAGE_DETAILS_VIEW: UsageDetailsView = 'ring'

export function normalizeUsageDetailsView(value: unknown): UsageDetailsView {
  if (value === 'trend' || value === 'pace' || value === 'ring') {
    return value
  }
  return DEFAULT_USAGE_DETAILS_VIEW
}

export type UsageTrendAccountInput = {
  id: string
  label: string
  usedPercent: number | null
  resetsAt: number | null
  updatedAt: number
  stale: boolean
}

export type UsageTrendSample = {
  tMs: number
  pooled: number
  evenPace: number
  projected: boolean
  recorded: boolean
  perAccount: { id: string; label: string; value: number }[]
}

export type UsagePaceBucket = {
  index: number
  startMs: number
  endMs: number
  recorded: boolean
  future: boolean
  pooledBurn: number
  perAccount: { id: string; label: string; burn: number }[]
}

export type UsageRefillInfo = {
  inMs: number
  gainPercent: number
}

export type UsageWindowTrend = {
  startMs: number
  endMs: number
  nowMs: number
  windowMinutes: number
  recordedSinceMs: number | null
  isDayOne: boolean
  dottedOrigin: UsageTrendSample | null
  samples: UsageTrendSample[]
  projection: UsageTrendSample[]
  paceBuckets: UsagePaceBucket[]
  evenPacePerBucket: number
  nextRefill: UsageRefillInfo | null
  accountOrder: { id: string; label: string }[]
}
