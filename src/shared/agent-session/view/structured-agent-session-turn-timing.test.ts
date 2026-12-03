import { describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { selectStructuredAgentTurnBars } from './structured-agent-session-turn-timing'

describe('settled turns', () => {
  it('times nothing for a send that ended in doubt without opening a turn', () => {
    const { settledTurns } = selectStructuredAgentTurnBars(
      [],
      [
        {
          clientMessageId: 'c1',
          fence: 1,
          payloadFingerprint: 'f',
          dispatchState: 'unknown',
          providerItemId: null,
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      ],
      null
    )
    expect(settledTurns.has(agentJournalSubmissionKey('c1'))).toBe(true)
    expect(settledTurns.get(agentJournalSubmissionKey('c1'))).toBeNull()
  })
})
