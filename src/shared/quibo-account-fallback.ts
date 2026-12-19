/** Account fallback policy exported for an external dispatcher; format in docs/quibo/ACCOUNT-FALLBACK.md. */
export const QUIBO_CLAUDE_WORKER_ENV = 'LH_ALLOW_CLAUDE_WORKER'
export const QUIBO_FALLBACK_EXHAUSTED_PERCENT = 100

export type QuiboFallbackEntry =
  | { provider: 'cursor' }
  | { provider: 'claude'; accountId: string; label: string; requiresEnv: string }

export type QuiboFallbackPolicy = {
  version: 1
  kind: 'quibo.account-fallback-policy'
  exhaustedAtPercent: number
  /** Ordered: the first eligible entry wins. */
  chain: QuiboFallbackEntry[]
}

export type QuiboFallbackReading = {
  signedOut: boolean
  windows: readonly ({ usedPercent: number; resetsAt: number | null } | null | undefined)[]
}

export type QuiboFallbackState =
  | 'available'
  | 'usage-unknown'
  | 'exhausted'
  | 'signed-out'
  | 'gated'

export function buildQuiboFallbackPolicy(
  claudeAccounts: readonly { accountId: string; label: string }[]
): QuiboFallbackPolicy {
  return {
    version: 1,
    kind: 'quibo.account-fallback-policy',
    exhaustedAtPercent: QUIBO_FALLBACK_EXHAUSTED_PERCENT,
    chain: [
      { provider: 'cursor' },
      ...claudeAccounts.map(({ accountId, label }) => ({
        provider: 'claude' as const,
        accountId,
        label,
        requiresEnv: QUIBO_CLAUDE_WORKER_ENV
      }))
    ]
  }
}

function entryState(
  entry: QuiboFallbackEntry,
  reading: QuiboFallbackReading,
  options: { allowClaudeWorker: boolean; now: number; exhaustedAtPercent: number }
): QuiboFallbackState {
  if (entry.provider === 'claude' && !options.allowClaudeWorker) {
    return 'gated'
  }
  if (reading.signedOut) {
    return 'signed-out'
  }
  const windows = reading.windows.filter((window) => window != null)
  // A window past its reset time no longer says anything about the quota.
  const exhausted = windows.some(
    (window) =>
      window.usedPercent >= options.exhaustedAtPercent &&
      (window.resetsAt === null || window.resetsAt > options.now)
  )
  if (exhausted) {
    return 'exhausted'
  }
  return windows.length > 0 ? 'available' : 'usage-unknown'
}

export function previewQuiboFallback(
  policy: QuiboFallbackPolicy,
  readingFor: (entry: QuiboFallbackEntry) => QuiboFallbackReading,
  options: { allowClaudeWorker: boolean; now: number }
): {
  rows: { entry: QuiboFallbackEntry; state: QuiboFallbackState }[]
  /** Entry a dispatcher would use now, and the one it moves to when that runs out. */
  current: QuiboFallbackEntry | null
  next: QuiboFallbackEntry | null
} {
  const rows = policy.chain.map((entry) => ({
    entry,
    state: entryState(entry, readingFor(entry), {
      ...options,
      exhaustedAtPercent: policy.exhaustedAtPercent
    })
  }))
  const eligible = rows.filter((row) => row.state === 'available' || row.state === 'usage-unknown')
  return { rows, current: eligible[0]?.entry ?? null, next: eligible[1]?.entry ?? null }
}
