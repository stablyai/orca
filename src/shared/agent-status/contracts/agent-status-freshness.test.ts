import { describe, expect, it } from 'vitest'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  isAgentStatusFresh,
  isAgentStatusFreshForPane,
  isFreshNonDoneAgentStatusForPane
} from './agent-status-freshness'

const OLD = 1_000
const NOW = OLD + AGENT_STATUS_STALE_AFTER_MS + 1

describe('pane-aware agent status freshness', () => {
  it('keeps waiting and blocked fresh past the age gate only while a PTY is live', () => {
    for (const state of ['waiting', 'blocked'] as const) {
      expect(isAgentStatusFreshForPane({ state, updatedAt: OLD }, NOW, true)).toBe(true)
      expect(isAgentStatusFreshForPane({ state, updatedAt: OLD }, NOW, false)).toBe(false)
      expect(isFreshNonDoneAgentStatusForPane({ state, updatedAt: OLD }, NOW, true)).toBe(true)
      expect(isFreshNonDoneAgentStatusForPane({ state, updatedAt: OLD }, NOW, false)).toBe(false)
    }
  })

  it('keeps the age gate for working rows even with a live PTY', () => {
    expect(isAgentStatusFreshForPane({ state: 'working', updatedAt: OLD }, NOW, true)).toBe(false)
    expect(isAgentStatusFresh({ updatedAt: OLD }, NOW)).toBe(false)
  })

  it('never treats unconfirmed restores as fresh, and keeps host-owned rows fresh', () => {
    expect(
      isAgentStatusFreshForPane(
        { state: 'waiting', updatedAt: OLD, restoredUnconfirmed: true },
        NOW,
        true
      )
    ).toBe(false)
    expect(
      isAgentStatusFreshForPane(
        { state: 'waiting', updatedAt: OLD, structuredHostOwned: true },
        NOW,
        false
      )
    ).toBe(true)
  })

  it('does not report done rows as fresh non-done statuses', () => {
    expect(isFreshNonDoneAgentStatusForPane({ state: 'done', updatedAt: OLD }, NOW, true)).toBe(
      false
    )
  })
})
