import { clampUsedPercent } from './usage-percentage-display'

export type UsageDetailsView = 'ring' | 'trend' | 'pace'

export type UsageDetailsViewByAgent = Record<string, UsageDetailsView>

export const DEFAULT_USAGE_DETAILS_VIEW: UsageDetailsView = 'ring'

export function normalizeUsageDetailsView(value: unknown): UsageDetailsView {
  if (value === 'trend' || value === 'pace' || value === 'ring') {
    return value
  }
  return DEFAULT_USAGE_DETAILS_VIEW
}

export function normalizeUsageDetailsViewByAgent(value: unknown): UsageDetailsViewByAgent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const out: UsageDetailsViewByAgent = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key && (raw === 'ring' || raw === 'trend' || raw === 'pace')) {
      out[key] = raw
    }
  }
  return out
}

/** Resolve one agent's chart view, falling back to the legacy global view so upgrades change nothing. */
export function resolveAgentUsageDetailsView(
  provider: string,
  byAgent: UsageDetailsViewByAgent | undefined,
  legacyGlobalView: UsageDetailsView = DEFAULT_USAGE_DETAILS_VIEW
): UsageDetailsView {
  const saved = byAgent?.[provider]
  if (saved === 'ring' || saved === 'trend' || saved === 'pace') {
    return saved
  }
  return normalizeUsageDetailsView(legacyGlobalView)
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
  /** Null until every account has a reading; each account's last value is carried forward. */
  pooled: number | null
  /** Only accounts with a reading at or before tMs. */
  perAccount: { id: string; label: string; value: number }[]
}

/** A window reset in an account's readings at tMs; value is its shown usage just before. */
export type UsageTrendReset = {
  accountId: string
  label: string
  tMs: number
  value: number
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

/** The last 7 days up to now, the same timeline for every agent and window. */
export type UsageWindowTrend = {
  startMs: number
  endMs: number
  nowMs: number
  windowMinutes: number
  recordedSinceMs: number | null
  isDayOne: boolean
  samples: UsageTrendSample[]
  resets: UsageTrendReset[]
  paceBuckets: UsagePaceBucket[]
  evenPacePerBucket: number
  nextRefill: UsageRefillInfo | null
  accountOrder: { id: string; label: string }[]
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
