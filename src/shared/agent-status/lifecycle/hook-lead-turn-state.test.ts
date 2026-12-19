import { describe, expect, it } from 'vitest'
import { hookRestoredLeadTurnState } from './hook-lead-turn-state'

const rest = (overrides: Record<string, unknown> = {}) => ({
  state: 'done' as const,
  sessionBoundary: true,
  turnEndedAt: 1_800_000_000_000,
  hostTurn: { currentTurnKey: 'turn:1', completed: { turnKey: 'turn:1' } },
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

  it('rejects a carried end with no completed turn for its own turn key', () => {
    expect(hookRestoredLeadTurnState(rest({ hostTurn: { currentTurnKey: 'turn:2' } }))).toBeNull()
    expect(
      hookRestoredLeadTurnState(
        rest({ hostTurn: { currentTurnKey: 'turn:2', completed: { turnKey: 'turn:1' } } })
      )
    ).toBeNull()
  })

  it('still reads an ordinary done turn', () => {
    expect(
      hookRestoredLeadTurnState({ state: 'done', sessionBoundary: false, hostTurn: undefined })
    ).toBe('done')
  })
})
