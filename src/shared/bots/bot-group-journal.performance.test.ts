import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { createBotGroupJournalIndexer } from './bot-group-journal'
import type { BotGroupMessage } from './bot-group-schema'
import { botGroupVisibleMessages } from './bot-group-turn-presentation'

const sessionId = 'bot-group-member-scout'
const rowsPerWake = 25

it.each([100, 1_000])('leaves %i unchanged item wake journals unread', (size) => {
  const index = createBotGroupJournalIndexer()
  let lookups = 0
  let submissionVisits = 0
  let journalVisits = 0
  const anchors = new Map<string, string>()
  const submissions: AgentJournalSubmission[] = []
  const items: AgentJournalRenderItem[] = []
  const messages: BotGroupMessage[] = Array.from({ length: size }, (_, n) => {
    const operationId = `op-${n}`
    const turnItemId = `turn-${n}`
    const userItemId = agentJournalSubmissionKey(operationId)
    anchors.set(turnItemId, userItemId)
    submissions.push({
      get clientMessageId() {
        submissionVisits += 1
        return operationId
      },
      dispatchState: 'accepted',
      fence: 1,
      payloadFingerprint: operationId,
      providerItemId: null,
      reason: null,
      submittedAt: 1,
      resolvedAt: 2
    })
    const common = { revision: 1, observedAt: 1, turnScope: { kind: 'turn', turnItemId } } as const
    items.push(
      {
        ...common,
        itemId: turnItemId,
        sequence: items.length,
        body: {
          kind: 'turn',
          state: 'completed',
          turnId: turnItemId,
          outcome: 'success',
          userItemId
        }
      },
      {
        ...common,
        itemId: userItemId,
        sequence: items.length + 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Item changed' }] }
      },
      ...Array.from({ length: rowsPerWake - 3 }, (_, row): AgentJournalRenderItem => ({
        ...common,
        itemId: `read-${n}-${row}`,
        sequence: items.length + 2 + row,
        body: { kind: 'tool-call', name: 'Read', input: {}, state: 'completed' }
      })),
      {
        ...common,
        itemId: `answer-${n}`,
        sequence: items.length + rowsPerWake - 1,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'NO_REPLY' }] }
      }
    )
    return {
      id: `wake-${n}`,
      sequence: n,
      groupId: 'room',
      author: { kind: 'bot', id: 'scout', name: 'Scout' },
      text: 'Scout read an update',
      createdAt: n,
      fromItems: true,
      turns: [
        { operationId, sessionId, botId: 'scout', botName: 'Scout', agent: 'codex', avatar: null }
      ]
    }
  })

  function reader(rows: AgentJournalRenderItem[]) {
    // Observe the index's input traversal separately from repeated operation reads.
    rows.forEach((row, offset) => {
      Object.defineProperty(rows, offset, {
        get: () => {
          journalVisits += 1
          return row
        }
      })
    })
    const read = index({ items: rows, submissions }, anchors)
    return {
      groupTurnItems(operation: string, workerIds?: readonly string[]) {
        lookups += 1
        return read(operation, workerIds)
      }
    }
  }

  const initial = reader(items)
  const sessions = new Map([[sessionId, initial]])
  expect(botGroupVisibleMessages(messages, sessions)).toEqual([])
  expect([lookups, submissionVisits, journalVisits]).toEqual([size, size * 2, size * rowsPerWake])
  const unchanged = initial.groupTurnItems('op-0')
  lookups = 0
  submissionVisits = 0
  journalVisits = 0

  // Another member reports; a draft edit can also render again with the same readers.
  const other = new Map(sessions).set('other-member', { groupTurnItems: () => [] })
  expect(botGroupVisibleMessages(messages, other)).toEqual([])
  expect(botGroupVisibleMessages(messages, other)).toEqual([])
  expect([lookups, submissionVisits, journalVisits]).toEqual([0, 0, 0])

  const answer = items.at(-1)!
  const changed = [
    ...items.slice(0, -1),
    {
      ...answer,
      revision: 2,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'The docs are current.' }]
      }
    } satisfies AgentJournalRenderItem
  ]
  journalVisits = 0
  const advanced = reader(changed)
  expect(botGroupVisibleMessages(messages, new Map([[sessionId, advanced]]))).toEqual([
    messages[size - 1]
  ])
  expect([lookups, submissionVisits, journalVisits]).toEqual([size, size, size * rowsPerWake])
  expect(advanced.groupTurnItems('op-0')).toBe(unchanged)

  const card: AgentJournalRenderItem = {
    itemId: 'late-note',
    revision: 1,
    sequence: changed.length,
    observedAt: 2,
    turnScope: { kind: 'turn', turnItemId: 'turn-0' },
    body: {
      kind: 'bot-item-note',
      noteId: 'note',
      by: 'bot',
      entries: [{ uid: 'item', number: 1, title: 'Docs', status: 'planned', event: 'made' }]
    }
  }
  const withNote = reader([...changed, card])
  expect(botGroupVisibleMessages(messages, new Map([[sessionId, withNote]]))).toEqual([
    messages[0],
    messages[size - 1]
  ])
})
