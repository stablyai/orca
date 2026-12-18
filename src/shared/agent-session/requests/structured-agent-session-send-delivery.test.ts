import { describe, expect, it } from 'vitest'
import {
  structuredAgentSessionSendDelivery,
  structuredAgentSessionSendWire
} from './structured-agent-session-send-delivery'

describe('structuredAgentSessionSendDelivery', () => {
  it.each([
    {
      requested: undefined,
      targetAgent: 'antigravity',
      currentAgent: 'codex',
      expected: 'queue'
    },
    {
      requested: 'queue-if-active' as const,
      targetAgent: 'antigravity',
      currentAgent: 'codex',
      expected: 'queue'
    },
    {
      requested: undefined,
      targetAgent: 'codex',
      currentAgent: 'codex',
      expected: 'steer'
    },
    {
      requested: undefined,
      targetAgent: undefined,
      currentAgent: 'codex',
      expected: 'steer'
    },
    {
      requested: 'queue-if-active' as const,
      targetAgent: undefined,
      currentAgent: 'codex',
      expected: 'queue'
    }
  ])(
    'returns $expected for requested=$requested targetAgent=$targetAgent currentAgent=$currentAgent',
    ({ requested, targetAgent, currentAgent, expected }) => {
      expect(structuredAgentSessionSendDelivery({ requested, targetAgent, currentAgent })).toBe(
        expected
      )
    }
  )

  it('sends queue-if-active with targetSelection when steering to another agent', () => {
    expect(
      structuredAgentSessionSendWire({
        requested: undefined,
        queueSupported: true,
        targetSelection: { agent: 'antigravity' },
        currentAgent: 'codex'
      })
    ).toEqual({
      delivery: 'queue-if-active',
      targetSelection: { agent: 'antigravity' }
    })
  })
})
