import type { PrepaidBalanceEntry } from './rate-limits/rate-limit-types'

/** Private desktop IPC only. Never merge into RateLimitState, settings or runtime snapshots. */
export type KimiBalance = {
  configured: boolean
  automatic: boolean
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

export type KimiDesktopApi = {
  read: () => Promise<KimiBalance>
  refresh: (manual: boolean) => Promise<KimiBalance>
  replace: (key: string | null) => Promise<KimiBalance>
  automatic: (enabled: boolean) => Promise<KimiBalance>
  onChange: (listener: () => void) => () => void
}
