import { describe, expect, it } from 'vitest'
import { carriedTurnEnd, hookRestoredLeadTurnState } from './hook-lead-turn-state'

const rest = (overrides: Record<string, unknown> = {}) => ({
  state: 'done' as const,
  sessionBoundary: true,
  turnEndedAt: 1_800_000_000_000,
  hostTurn: {
    owner: 'claude:s1',
    currentTurnKey: 'turn:1',
    completed: { turnKey: 'turn:1', endedAt: 1 }
  },
  ...overrides
})

describe('hookRestoredLeadTurnState', () => {
  it('adopts a restated rest that kept its own completed turn', () => {
    expect(hookRestoredLeadTurnState(rest())).toBe('done')
    expect(hookRestoredLeadTurnState(rest({ hookEventName: 'PostCompact' }))).toBe('done')
    // Rows from before hostTurn was persisted carry no turn key to check.
    expect(hookRestoredLeadTurnState(rest({ hostTurn: undefined }))).toBe('done')
  })

  it('rejects every session start or end spelling', () => {
    for (const name of [
      'SessionStart',
      'session_start',
      'session-start',
      'session_end',
      'SessionEnd',
      'agent_end',
      'on_session_start'
    ]) {
      expect(hookRestoredLeadTurnState(rest({ hookEventName: name })), name).toBeNull()
    }
  })

  it('rejects a boundary-stamped rest even when the turn keys match', () => {
    expect(
      hookRestoredLeadTurnState(
        rest({
          hostTurn: {
            owner: 'claude:s1',
            currentTurnKey: 'turn:1',
            completed: { turnKey: 'turn:1', endedAt: 1 },
            boundary: true
          }
        })
      )
    ).toBeNull()
  })

  it('rejects a carried end with no completed turn for its own turn key', () => {
    expect(
      hookRestoredLeadTurnState(
        rest({ hostTurn: { owner: 'claude:s1', currentTurnKey: 'turn:2' } })
      )
    ).toBeNull()
    expect(
      hookRestoredLeadTurnState(
        rest({
          hostTurn: {
            owner: 'claude:s1',
            currentTurnKey: 'turn:2',
            completed: { turnKey: 'turn:1', endedAt: 1 }
          }
        })
      )
    ).toBeNull()
  })

  it('still reads an ordinary done turn with its completed-turn timestamp', () => {
    expect(
      hookRestoredLeadTurnState({
        state: 'done',
        sessionBoundary: false,
        turnEndedAt: 1_800_000_000_000,
        hostTurn: undefined
      })
    ).toBe('done')
  })

  it('rejects a relayed rest whose turn end is carried', () => {
    expect(
      hookRestoredLeadTurnState(rest({ hookEventName: 'PostCompact', turnEndCarried: true }))
    ).toBeNull()
  })

  it('rejects a legacy done row with no completed-turn timestamp', () => {
    expect(hookRestoredLeadTurnState({ state: 'done', sessionBoundary: false })).toBeNull()
    expect(hookRestoredLeadTurnState({ state: 'done', sessionBoundary: true })).toBeNull()
  })
})

describe('carriedTurnEnd', () => {
  it('flags an end carried from another turn or a session boundary', () => {
    expect(carriedTurnEnd(undefined)).toBe(false)
    expect(
      carriedTurnEnd({
        owner: 'claude:s1',
        currentTurnKey: 'turn:1',
        completed: { turnKey: 'turn:1', endedAt: 1 }
      })
    ).toBe(false)
    expect(carriedTurnEnd({ owner: 'claude:s1', currentTurnKey: 'turn:1' })).toBe(true)
    expect(
      carriedTurnEnd({
        owner: 'claude:s1',
        currentTurnKey: 'turn:1',
        completed: { turnKey: 'turn:2', endedAt: 1 }
      })
    ).toBe(true)
    expect(
      carriedTurnEnd({
        owner: 'claude:s1',
        currentTurnKey: 'turn:1',
        boundary: true,
        completed: { turnKey: 'turn:1', endedAt: 1 }
      })
    ).toBe(true)
  })
})
