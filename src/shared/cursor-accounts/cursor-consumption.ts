import { CURSOR_ON_DEMAND_BUCKET_NAME } from '../agent-usage/rate-limits/cursor-usage-buckets'

/** One saved Cursor login, in list order. No secrets. */
export type CursorConsumptionAccount = {
  id: string
  hasSession: boolean
  /** A reading or a held quota failure says the included allowance is gone. */
  includedExhausted: boolean
  sharedPool: boolean
}

export type CursorUsageInput = {
  status: string
  error?: string | null
  buckets?: readonly { name: string; usedPercent: number; resetsAt?: number | null }[]
  monthly?: { usedPercent: number; resetsAt?: number | null } | null
  sharedPool?: boolean
}

/** cursor-agent's own quota refusal, only when the chunk starts with it. */
export const CURSOR_INCLUDED_QUOTA_NOTICE =
  /^\s*(?:you(?:'ve| have) (?:hit|reached|exceeded) your usage limit|usage limit exceeded|rate limit exceeded)\b/i

export function isCursorIncludedQuotaFailure(text: string): boolean {
  return CURSOR_INCLUDED_QUOTA_NOTICE.test(text)
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return Object.fromEntries(Object.entries(value))
}

/**
 * Enterprise usage that is one shared pool rather than each login's own allowance.
 * A team seat that still reports individualUsage keeps its own wallet.
 */
export function cursorUsageSharesOnePool(data: unknown): boolean {
  const body = plainRecord(data)
  if (!body) {
    return false
  }
  const team = plainRecord(body.teamUsage)
  if (!team || !Object.values(team).some((value) => value !== null && typeof value === 'object')) {
    return false
  }
  if (body.individualUsage == null) {
    return true
  }
  const individual = plainRecord(body.individualUsage)
  return individual !== null && Object.values(individual).every((value) => value == null)
}

export function includedPercents(input: CursorUsageInput): number[] {
  const pools = (input.buckets ?? [])
    .filter((bucket) => bucket.name !== CURSOR_ON_DEMAND_BUCKET_NAME)
    .map((bucket) => bucket.usedPercent)
  return input.monthly ? [...pools, input.monthly.usedPercent] : pools
}

/** On-demand spend is not included allowance. Unknown usage is not exhaustion. */
export function isIncludedQuotaExhausted(input: CursorUsageInput): boolean {
  if (input.status !== 'ok' || input.sharedPool) {
    return false
  }
  const percents = includedPercents(input)
  return percents.length > 0 && percents.every((percent) => percent >= 100)
}

export function poolSharesQuota(accounts: readonly CursorConsumptionAccount[]): boolean {
  return accounts.some((account) => account.hasSession && account.sharedPool)
}

/**
 * First saved login that can take a new call.
 * A shared-pool login is eligible even when its meters read full, and it is not skipped.
 * A personal login is skipped only after its own included allowance is gone.
 */
export function selectConsumingAccount(
  accounts: readonly CursorConsumptionAccount[]
): string | null {
  return (
    accounts.find(
      (account) => account.hasSession && (account.sharedPool || !account.includedExhausted)
    )?.id ?? null
  )
}

export type QuotaRetryDecision = {
  accounts: CursorConsumptionAccount[]
  retry: boolean
  nextId: string | null
}

/**
 * Mark the login this call actually used, then name who should take the retry.
 * A shared-pool login is not marked exhausted and is not rotated away from.
 * A missing login is not charged to whoever is installed now.
 */
export function retryAfterQuotaFailure(
  accounts: readonly CursorConsumptionAccount[],
  failedId: string | null,
  alreadyRetried: boolean
): QuotaRetryDecision {
  const failed = failedId === null ? undefined : accounts.find((account) => account.id === failedId)
  // No recorded login, a removed login, or a shared pool: do not mark a different login exhausted.
  if (failedId === null || !failed || failed.sharedPool) {
    return {
      accounts: accounts.map((account) => ({ ...account })),
      retry: false,
      nextId: failed?.sharedPool ? failed.id : selectConsumingAccount(accounts)
    }
  }
  const nextAccounts = accounts.map((account) =>
    account.id === failedId ? { ...account, includedExhausted: true } : { ...account }
  )
  const nextId = selectConsumingAccount(nextAccounts)
  return {
    accounts: nextAccounts,
    retry: !alreadyRetried && nextId !== null && nextId !== failedId,
    nextId
  }
}

export function logoutAccount<T extends { id: string; hasSession: boolean }>(
  accounts: readonly T[],
  id: string
): T[] {
  return accounts.map((account) =>
    account.id === id ? { ...account, hasSession: false } : account
  )
}

export function removeAccount<T extends { id: string }>(accounts: readonly T[], id: string): T[] {
  return accounts.filter((account) => account.id !== id)
}

export function reorderAccounts<T extends { id: string }>(
  accounts: readonly T[],
  orderedIds: readonly string[]
): T[] {
  const rank = new Map(orderedIds.map((id, index) => [id, index]))
  return [...accounts].sort(
    (left, right) =>
      (rank.get(left.id) ?? orderedIds.length) - (rank.get(right.id) ?? orderedIds.length)
  )
}

/** Nearest reset still ahead, else the earliest known one. */
export function soonestResetAt(
  times: readonly (number | null | undefined)[],
  now = Date.now()
): number | null {
  const known = times.filter(
    (time): time is number => typeof time === 'number' && Number.isFinite(time)
  )
  if (known.length === 0) {
    return null
  }
  const pending = known.filter((time) => time > now)
  return Math.min(...(pending.length > 0 ? pending : known))
}
