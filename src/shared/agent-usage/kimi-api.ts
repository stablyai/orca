import type { PrepaidBalanceEntry } from './rate-limits/rate-limit-types'

/** Private desktop IPC only. Never merge into RateLimitState, settings or runtime snapshots. */
export type KimiBalance = {
  configured: boolean
  keyChangeError?: 'unconfirmed' | 'different' | 'absent' | 'unknown'
  automatic: boolean
  preferenceRevision: number
  pendingAutomatic: boolean | null
  entry: PrepaidBalanceEntry | null
  updatedAt: number | null
  retryAt: number | null
  error:
    | 'unauthorized'
    | 'forbidden'
    | 'limited'
    | 'service'
    | 'invalid'
    | 'network'
    | 'storage'
    | null
}

// An unconfirmed write pauses polling even when the new value is already readable.
export function canPollKimi(balance: KimiBalance | null): boolean {
  return (
    !!balance?.configured &&
    balance.automatic &&
    balance.pendingAutomatic === null &&
    balance.error !== 'unauthorized' &&
    balance.error !== 'forbidden'
  )
}

export function canRefreshKimi(balance: KimiBalance | null): boolean {
  return !!balance?.configured || balance?.error === 'storage'
}

export type KimiDesktopApi = {
  read: (mode?: 'snapshot') => Promise<KimiBalance>
  refresh: (...args: [manual: false] | [manual: true, revision: number]) => Promise<KimiBalance>
  replace: (key: string | null) => Promise<KimiBalance>
  automatic: (enabled: boolean, preferenceRevision: number) => Promise<KimiBalance>
  onChange: (listener: () => void) => () => void
}
