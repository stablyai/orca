import type { ProviderRateLimits, ProviderRateLimitStatus } from './rate-limit-types'

export const ACCOUNT_USAGE_UPDATES_CLIENT_CAPABILITY = 'accounts.usage-updates.v1'

export type AccountUsageUpdate<T = ProviderRateLimits> = {
  provider: 'claude' | 'codex'
  /** Null addresses the selected slot. The reading carries its own account attribution. */
  accountId: string | null
  rateLimits: T
  isFetching: boolean
}

type UsageState<T> = {
  claude: T | null
  codex: T | null
  inactiveClaudeAccounts: UsageRow<T>[]
  inactiveCodexAccounts: UsageRow<T>[]
}
type UsageRow<T> = {
  accountId: string
  rateLimits: T | null
  updatedAt: number
  isFetching: boolean
}

type AccountUsageSlot = Pick<AccountUsageUpdate, 'provider' | 'accountId'>

export function accountUsageUpdateKey(update: AccountUsageSlot): string {
  return JSON.stringify([update.provider, update.accountId])
}

export function setAccountUsageUpdate<T extends AccountUsageSlot>(
  pending: Map<string, T>,
  update: T
): void {
  pending.set(accountUsageUpdateKey(update), update)
}

export function applyAccountUsageUpdates<T extends { updatedAt: number }, S extends UsageState<T>>(
  state: S,
  updates: readonly AccountUsageUpdate<T>[]
): S {
  if (!updates.length) {
    return state
  }
  const next = { ...state }
  const inactive: Partial<Record<AccountUsageUpdate['provider'], Map<string, UsageRow<T>>>> = {}
  for (const update of updates) {
    const { provider, accountId, rateLimits, isFetching } = update
    if (accountId === null) {
      next[provider] = rateLimits
      continue
    }
    const rows = (inactive[provider] ??= new Map())
    rows.set(accountId, { accountId, rateLimits, updatedAt: rateLimits.updatedAt, isFetching })
  }
  for (const provider of ['claude', 'codex'] as const) {
    const changed = inactive[provider]
    if (changed) {
      const key = provider === 'claude' ? 'inactiveClaudeAccounts' : 'inactiveCodexAccounts'
      next[key] = next[key].map((row) => {
        const updated = changed.get(row.accountId)
        changed.delete(row.accountId)
        return updated ?? row
      })
      for (const row of changed.values()) {
        next[key].push(row)
      }
    }
  }
  return next
}

export type AccountUsageStreamDelta<T = ProviderRateLimits> = {
  type: 'usageDelta'
  /** A live update refers to the last roster sent on this subscription. */
  rosterRevision: number
  updates: AccountUsageUpdate<T>[]
}

const rateLimitStatuses = new Set<unknown>([
  'idle',
  'fetching',
  'ok',
  'error',
  'unavailable'
] satisfies ProviderRateLimitStatus[])

function isUsageRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUsageWindow(value: unknown): boolean {
  return (
    value === null ||
    (isUsageRecord(value) &&
      Number.isFinite(value.usedPercent) &&
      Number.isFinite(value.windowMinutes) &&
      (value.resetsAt === null || Number.isFinite(value.resetsAt)) &&
      (value.resetDescription === null || typeof value.resetDescription === 'string'))
  )
}

function isAccountUsageUpdate(value: unknown): value is AccountUsageUpdate {
  if (!isUsageRecord(value)) {
    return false
  }
  const { provider, accountId, rateLimits, isFetching } = value
  return (
    (provider === 'claude' || provider === 'codex') &&
    (accountId === null || (typeof accountId === 'string' && accountId.length > 0)) &&
    typeof isFetching === 'boolean' &&
    isUsageRecord(rateLimits) &&
    rateLimits.provider === provider &&
    Number.isFinite(rateLimits.updatedAt) &&
    isUsageWindow(rateLimits.session) &&
    isUsageWindow(rateLimits.weekly) &&
    (rateLimits.error === null || typeof rateLimits.error === 'string') &&
    rateLimitStatuses.has(rateLimits.status)
  )
}

function isAccountUsageDelta(value: unknown): value is AccountUsageStreamDelta {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'usageDelta' &&
    readAccountsRosterRevision(value) !== undefined &&
    'updates' in value &&
    Array.isArray(value.updates) &&
    value.updates.every(isAccountUsageUpdate)
  )
}

export function readAccountUsageDelta(value: unknown): AccountUsageStreamDelta | null {
  return isAccountUsageDelta(value) ? value : null
}

export function readAccountsRosterRevision(value: unknown): number | undefined {
  return value &&
    typeof value === 'object' &&
    'rosterRevision' in value &&
    typeof value.rosterRevision === 'number'
    ? value.rosterRevision
    : undefined
}
