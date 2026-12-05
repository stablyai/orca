import { expect, it, vi } from 'vitest'
import type { AgentSessionOptionsResult } from '../protocol/agent-session-options-result'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionState } from '../structured-agent-session-options'
import { createStructuredAgentSessionOptionsReadOwner } from './structured-agent-session-options-read-owner'

it.each(['account order', 'failed read'])(
  'keeps recovery invalidated by %s hidden until the next accepted options read',
  async (cause) => {
    vi.useFakeTimers()
    const seed = () => createStructuredAgentSessionOptionState('claude')
    const reader = createStructuredAgentSessionOptionsReadOwner(seed())
    const owner = ['claude', 'session-a']
    const recovered: AgentSessionOptionsResult = {
      models: [],
      current: {},
      acceptsImages: true,
      canSwitchAccount: cause === 'account order',
      accountRecovery: { kind: 'account', id: 'next', validUntil: 10_000, turnItemId: 'cut' }
    }
    let unavailable = false
    const detach = reader.attach({
      owner,
      reset: [],
      sessionId: 'session-a',
      fence: 1,
      seed,
      controller: createStructuredSessionSelectionController(() => {}),
      eligible: true,
      optionCatalog: null,
      newLaunch: false,
      coherentCatalog: false,
      authority: () => 'host',
      isCurrent: () => true,
      request: async () => {
        if (unavailable) {
          throw new Error('options unavailable')
        }
        return structuredClone(recovered)
      }
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(reader.supportFor(owner)?.result.accountRecovery).toMatchObject({ id: 'next' })

      unavailable = true
      reader.invalidate(cause === 'account order' ? { accountRecoveryOwner: owner } : undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(reader.supportFor(owner)?.result).toMatchObject({
        canSwitchAccount: false,
        acceptsImages: true
      })
      expect(reader.supportFor(owner)?.result.accountRecovery).toBeUndefined()

      unavailable = false
      await vi.runAllTimersAsync()
      expect(reader.supportFor(owner)?.result.accountRecovery).toMatchObject({ id: 'next' })
    } finally {
      detach()
      vi.useRealTimers()
    }
  }
)
