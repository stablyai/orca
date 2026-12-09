import { afterEach, expect, it, vi } from 'vitest'
import * as contextClear from '../../conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from './structured-agent-session-reducer'

const epoch = 'epoch'
const sessionId = 'bot-group-member'

function statusRow(sequence: number): AgentJournalRenderItem {
  return {
    itemId: `status-${sequence}`,
    sequence,
    revision: 1,
    observedAt: sequence,
    body: { kind: 'status', text: 'Progress' }
  }
}

function append(state: StructuredAgentSessionState, item: AgentJournalRenderItem) {
  return reduceStructuredAgentSession(
    state,
    {
      type: 'event',
      event: {
        type: 'batch',
        sessionId,
        batch: {
          cursor: { epoch, sequence: item.sequence },
          items: [item],
          submissions: [],
          removedItemIds: []
        }
      }
    },
    item.observedAt
  )
}

afterEach(() => vi.restoreAllMocks())

// PR #54968: leaving global continuation after targeted paging must not rescan retained rows.
it.each([300, 3000])(
  'keeps continuation without scanning %i rows on unrelated appends',
  (count) => {
    const oldest = { epoch, sequence: 2 }
    const newest = { epoch, sequence: count + 1 }
    let state = reduceStructuredAgentSession(
      EMPTY_STRUCTURED_AGENT_SESSION,
      {
        type: 'history-page',
        page: {
          sessionId,
          epoch,
          direction: 'tail',
          items: Array.from({ length: count }, (_, index) => statusRow(index + 2)),
          removedItemIds: [],
          submissions: [],
          hasOlder: true,
          hasNewer: false,
          liveCursor: newest,
          window: { oldest, newest, nextCursor: oldest }
        }
      },
      1
    )

    const scansWindow = vi.spyOn(contextClear, 'agentSessionHasOlderTranscript')
    state = append(state, statusRow(count + 2))
    expect(state.items).toHaveLength(count + 1)
    expect(state.hasOlder).toBe(true)
    expect(scansWindow).not.toHaveBeenCalled()

    state = append(state, {
      ...statusRow(count + 3),
      body: {
        kind: 'status',
        text: 'Cleared',
        contextClear: { operationId: 'clear', afterFence: 1, clearedAt: count + 3 }
      }
    })
    expect(state.items).toHaveLength(count + 2)
    expect(state.hasOlder).toBe(false)
  }
)
