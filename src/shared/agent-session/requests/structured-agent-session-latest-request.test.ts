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

describe('latestStructuredAgentSessionFailure', () => {
  it('skips conversation command entries and command-turn failure rows', () => {
    seq = 0
    const turnFailure = agentSessionFailureFact('providerRejected', {
      detail: { text: 'Model gpt-x is not available.', audience: 'person' }
    })
    const commandFailure = agentSessionFailureFact('startFailed', {
      detail: { text: 'Compaction failed.', audience: 'person' }
    })
    const items = [
      row('u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Fix bug' }] }),
      row('t1', {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'failed',
        outcome: 'failure',
        userItemId: 'u1'
      }),
      row(
        's1',
        { kind: 'status', text: 'Model gpt-x is not available.', failure: turnFailure },
        { turnScope: { kind: 'turn', turnItemId: 't1' } }
      ),
      row('cmd-u1', {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/compact' }],
        command: { name: 'compact' }
      }),
      row('cmd-t1', {
        kind: 'turn',
        turnId: 'turn-cmd',
        state: 'failed',
        outcome: 'failure',
        userItemId: 'cmd-u1'
      }),
      row(
        'cmd-s1',
        { kind: 'status', text: 'Compaction failed.', failure: commandFailure },
        { turnScope: { kind: 'turn', turnItemId: 'cmd-t1' } }
      )
    ]

    expect(latestStructuredAgentSessionFailure(items, [])).toEqual({
      kind: 'providerRejected',
      detail: { text: 'Model gpt-x is not available.', audience: 'person' }
    })
    // Also keeps the failure when a trailing /compact command succeeds without a failure row.
    expect(latestStructuredAgentSessionFailure(items.slice(0, 5), [])).toEqual({
      kind: 'providerRejected',
      detail: { text: 'Model gpt-x is not available.', audience: 'person' }
    })
  })
})
