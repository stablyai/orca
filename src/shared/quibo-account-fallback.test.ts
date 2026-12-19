import { describe, expect, it } from 'vitest'
import { buildQuiboFallbackPolicy, previewQuiboFallback } from './quibo-account-fallback'

describe('quibo account fallback', () => {
  it('never dispatches to Claude without the worker opt-in, and skips exhausted accounts with it', () => {
    const policy = buildQuiboFallbackPolicy([
      { accountId: 'a', label: 'A' },
      { accountId: 'b', label: 'B' }
    ])
    const readingFor = (entry: (typeof policy.chain)[number]) => ({
      signedOut: false,
      windows: [
        entry.provider === 'claude' && entry.accountId === 'b'
          ? { usedPercent: 10, resetsAt: 2000 }
          : { usedPercent: 100, resetsAt: 2000 }
      ]
    })

    expect(
      previewQuiboFallback(policy, readingFor, { allowClaudeWorker: false, now: 1000 }).current
    ).toBeNull()
    expect(
      previewQuiboFallback(policy, readingFor, { allowClaudeWorker: true, now: 1000 }).current
    ).toMatchObject({ accountId: 'b', requiresEnv: 'LH_ALLOW_CLAUDE_WORKER' })
    expect(
      previewQuiboFallback(policy, readingFor, { allowClaudeWorker: true, now: 3000 }).current
    ).toEqual({ provider: 'cursor' })
  })
})
