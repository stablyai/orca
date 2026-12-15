import { clampUsedPercent } from './usage-percentage-display'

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
  /** Readings series id when it differs from the row id (Claude rows read by their usage account). */
  readingsAccountId?: string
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
  /** Where the pooled even-pace line is 0%; it reaches 100% one window later. */
  evenPaceStartMs: number
  windowMinutes: number
  recordedSinceMs: number | null
  isDayOne: boolean
  dottedOrigin: UsageTrendSample | null
  samples: UsageTrendSample[]
  projection: UsageTrendSample[]
  runOutAtMs: number | null
  paceBuckets: UsagePaceBucket[]
  evenPacePerBucket: number
  nextRefill: UsageRefillInfo | null
  /** hasHistory: readings span min(3h, window/5), so a per-account line is worth drawing. */
  accountOrder: { id: string; label: string; hasHistory: boolean }[]
}

export function computeUsageNextRefill(
  accounts: readonly UsageTrendAccountInput[],
  nowMs: number
): UsageRefillInfo | null {
  if (accounts.length < 2) {
    return null
  }
  let earliest: UsageTrendAccountInput | null = null
  for (const account of accounts) {
    if (account.resetsAt === null || account.resetsAt <= nowMs) {
      continue
    }
    if (!earliest || account.resetsAt < earliest.resetsAt!) {
      earliest = account
    }
  }
  if (!earliest || earliest.resetsAt === null) {
    return null
  }
  // Why: every account resetting at that moment gives its usage back together.
  const resetsAt = earliest.resetsAt
  const refilled = accounts.reduce(
    (sum, account) =>
      account.resetsAt === resetsAt && account.usedPercent !== null
        ? sum + clampUsedPercent(account.usedPercent)
        : sum,
    0
  )
  const gainPercent = Math.round(refilled / accounts.length)
  return gainPercent > 0 ? { inMs: resetsAt - nowMs, gainPercent } : null
}
