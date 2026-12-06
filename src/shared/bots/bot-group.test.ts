import { describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { createBotGroupJournalIndexer } from './bot-group'

const TURN = 'turn-1'
const REQUEST = 'request-1'
const WAKE = 'wake-1'

function item(
  itemId: string,
  body: AgentJournalRenderItem['body'],
  sequence: number,
  turnScope?: AgentJournalRenderItem['turnScope']
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    body,
    sequence,
    observedAt: sequence,
    ...(turnScope ? { turnScope } : {})
  }
}

function submission(clientMessageId: string): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: 'body',
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: 2
  }
}

/** A bot's turn in a group room, woken twice by item updates: the wakeups joined the running
 *  turn instead of opening one, so the room shows that turn once, under the request that opened
 *  it. */
function journal(): { items: AgentJournalRenderItem[]; submissions: AgentJournalSubmission[] } {
  return {
    items: [
      item(
        agentJournalSubmissionKey(REQUEST),
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'do the work' }] },
        1
      ),
      item(
        TURN,
        {
          kind: 'turn',
          turnId: TURN,
          state: 'running',
          userItemId: agentJournalSubmissionKey(REQUEST),
          startedAt: 10
        },
        2
      ),
      item(
        'answer-1',
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'working' }] },
        3,
        { kind: 'turn', turnItemId: TURN }
      ),
      item(
        agentJournalSubmissionKey(WAKE),
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'an item changed' }] },
        4,
        { kind: 'turn', turnItemId: TURN }
      ),
      item(
        'answer-2',
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'read the change' }] },
        5,
        { kind: 'turn', turnItemId: TURN }
      )
    ],
    submissions: [submission(REQUEST), submission(WAKE)]
  }
}

describe('a group room turn', () => {
  it('shows the turn the request opened once, and retains a joined wake’s own worker card', () => {
    const snapshot = journal()
    snapshot.items.push(
      item(
        'worker-start',
        {
          kind: 'agent-start',
          dispatchId: 'dispatch-wake',
          worker: {
            party: { address: 'worker', terminalHandle: null, orcaSessionId: null },
            name: 'Worker'
          },
          task: 'inspect'
        },
        6
      )
    )
    const index = createBotGroupJournalIndexer()(snapshot, [REQUEST, WAKE])
    expect(index(REQUEST).map((row) => row.itemId)).toEqual([
      TURN,
      'answer-1',
      agentJournalSubmissionKey(WAKE),
      'answer-2'
    ])
    expect(index(WAKE, ['dispatch-wake']).map((row) => row.itemId)).toEqual(['worker-start'])
    expect(index.joinedOwners.get(WAKE)).toBe(REQUEST)
  })

  it('keeps a rejected send visible without inheriting the turn it named', () => {
    const snapshot = journal()
    snapshot.submissions[1] = {
      ...snapshot.submissions[1]!,
      dispatchState: 'rejected',
      reason: 'Could not send',
      answeredInTurn: { turnItemId: TURN, via: 'start' }
    }
    const index = createBotGroupJournalIndexer()(snapshot, [REQUEST, WAKE])
    expect(index.joined.has(WAKE)).toBe(false)
    expect(index(WAKE)).toEqual([])
  })
})
