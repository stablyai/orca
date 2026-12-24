import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../failures/agent-session-failure'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { latestStructuredAgentSessionFailure } from './structured-agent-session-latest-request'

let seq = 0
const row = (itemId: string, body: unknown, extra: Record<string, unknown> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal rows with only the fields the readers read.
  ({
    itemId,
    revision: 1,
    sequence: ++seq,
    observedAt: seq,
    body,
    ...extra
  }) as AgentJournalRenderItem

const usageLimit = agentSessionFailureFact('usageLimitReached')
const failedRequest = [
  row('user', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Fix bug' }] }),
  row('user-turn', {
    kind: 'turn',
    turnId: 'turn-1',
    state: 'completed',
    outcome: 'failure',
    userItemId: 'user'
  }),
  row(
    'user-failure',
    { kind: 'status', text: 'Usage limit reached.', failure: usageLimit },
    { turnScope: { kind: 'turn', turnItemId: 'user-turn' } }
  )
]
const compact = (outcome: 'success' | 'failure') => [
  row('compact', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: '/compact' }],
    command: { name: 'compact' }
  }),
  row('compact-turn', {
    kind: 'turn',
    turnId: 'compact:1',
    state: 'completed',
    outcome,
    userItemId: 'compact'
  })
]

describe('latestStructuredAgentSessionFailure', () => {
  it('keeps the request failure after a /compact that succeeds', () => {
    const items = [...failedRequest, ...compact('success')]
    expect(latestStructuredAgentSessionFailure(items, [])).toEqual(usageLimit)
  })

  it('keeps the request failure after a /compact that fails', () => {
    const items = [
      ...failedRequest,
      ...compact('failure'),
      row(
        'compact-failure',
        {
          kind: 'status',
          text: 'Compaction failed.',
          failure: agentSessionFailureFact('compactionFailed')
        },
        { turnScope: { kind: 'turn', turnItemId: 'compact-turn' } }
      )
    ]
    expect(latestStructuredAgentSessionFailure(items, [])).toEqual(usageLimit)
  })
})
