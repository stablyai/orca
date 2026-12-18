import { describe, expect, it } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../contracts/agent-status-freshness'
import {
  agentRowStateDecaysAfter,
  resolveAgentRowState,
  resolveDecayedAgentRowState
} from './agent-row-decay-state'

const OLD = 1_000
const NOW = OLD + AGENT_STATUS_STALE_AFTER_MS + 1

describe('agent row decay state', () => {
  it('keeps waiting and blocked rows in their state while the PTY is live', () => {
    for (const state of ['waiting', 'blocked'] as const) {
      const entry = { state, updatedAt: OLD }
      expect(resolveAgentRowState(entry, NOW, true)).toBe(state)
      expect(resolveAgentRowState(entry, NOW, false)).toBe('idle')
      expect(agentRowStateDecaysAfter(entry, true)).toBeUndefined()
      expect(agentRowStateDecaysAfter(entry, false)).toBe(OLD + AGENT_STATUS_STALE_AFTER_MS)
    }
  })

  it('still decays working rows with a live PTY', () => {
    const entry = { state: 'working' as const, updatedAt: OLD }
    expect(resolveAgentRowState(entry, NOW, true)).toBe('unverifiable')
    expect(agentRowStateDecaysAfter(entry, true)).toBe(OLD + AGENT_STATUS_STALE_AFTER_MS)
  })

  it('keeps done, host-owned, and restored rows on their existing rules', () => {
    expect(resolveAgentRowState({ state: 'done', updatedAt: OLD }, NOW, true)).toBe('done')
    expect(
      resolveAgentRowState(
        { state: 'waiting', updatedAt: OLD, structuredHostOwned: true },
        NOW,
        false
      )
    ).toBe('waiting')
    expect(
      resolveAgentRowState(
        { state: 'waiting', updatedAt: OLD, restoredUnconfirmed: true },
        NOW,
        true
      )
    ).toBe('idle')
    expect(
      agentRowStateDecaysAfter({
        state: 'waiting',
        updatedAt: OLD,
        restoredUnconfirmed: true
      })
    ).toBeUndefined()
    expect(resolveDecayedAgentRowState({ state: 'blocked' }, true)).toBe('unverifiable')
  })
})
