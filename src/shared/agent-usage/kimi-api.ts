import type { PrepaidBalanceEntry } from './rate-limits/rate-limit-types'

/** Private desktop IPC only. Never merge into RateLimitState, settings or runtime snapshots. */
export type KimiBalance = {
  configured: boolean
  hidden: boolean
  keySaveUnconfirmed?: boolean
  keyChangeError?: 'unconfirmed' | 'different' | 'absent' | 'unknown'
  automatic: boolean
  preferenceRevision: number
  pendingAutomatic: boolean | null
  pendingVisibility?: boolean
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

export const emptyKimiBalance: KimiBalance = {
  configured: false,
  hidden: false,
  automatic: false,
  preferenceRevision: 0,
  pendingAutomatic: null,
  entry: null,
  updatedAt: null,
  retryAt: null,
  error: null
}

// An unconfirmed write pauses polling even when the new value is already readable.
export function canPollKimi(balance: KimiBalance | null): boolean {
  return (
    !!balance?.configured &&
    !balance.hidden &&
    balance.automatic &&
    balance.pendingAutomatic === null &&
    balance.error !== 'unauthorized' &&
    balance.error !== 'forbidden'
  )
}

export function canRefreshKimi(balance: KimiBalance | null): boolean {
  return !!balance?.configured || balance?.error === 'storage'
}

export type KimiRefreshResult = KimiBalance & { refreshSkipped?: 'stale' }
export type KimiRefreshArgs = [manual: false] | [manual: true | 'shared', revision: number]

export type KimiReplaceArgs = [key: string] | [key: null, revision: number]
export type KimiReplaceResult = KimiBalance & { removalSkipped?: 'stale' }

export type KimiDesktopApi = {
  read: (mode?: 'snapshot' | 'legacy-hidden') => Promise<KimiBalance>
  refresh: (...args: KimiRefreshArgs) => Promise<KimiRefreshResult>
  visibility: (visible: boolean, revision: number) => Promise<KimiBalance>
  replace: (...args: KimiReplaceArgs) => Promise<KimiReplaceResult>
  automatic: (enabled: boolean, preferenceRevision: number) => Promise<KimiBalance>
  onChange: (listener: () => void) => () => void
}
