import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { createStructuredQuestionProjection } from '../native-chat/transcript/messages/structured-agent-question-projection'
import { projectStructuredOrcaCardItem } from '../structured-automation-saved-projection'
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

  expectWorkerProjectionReuse(items, submissions, anchors, size)
})

function expectWorkerProjectionReuse(
  items: readonly AgentJournalRenderItem[],
  submissions: AgentJournalSubmission[],
  anchors: ReadonlyMap<string, string>,
  size: number
): void {
  const worker = (n: number): AgentJournalRenderItem => ({
    itemId: `start-${n}`,
    sequence: items.length + n,
    observedAt: 1,
    revision: 1,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'agent-start',
      dispatchId: `worker-${n}`,
      task: 'Check the docs',
      worker: {
        name: 'Reviewer',
        party: { address: `dispatch:worker-${n}`, terminalHandle: null, orcaSessionId: null }
      }
    }
  })
  const workers = Array.from({ length: size }, (_, n) => worker(n))
  const streamingRow: AgentJournalRenderItem = {
    itemId: 'streaming',
    sequence: items.length + size + 1,
    observedAt: 2,
    revision: 1,
    turnScope: { kind: 'turn', turnItemId: 'current-turn' },
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Checking…' }] }
  }
  const index = createBotGroupJournalIndexer()
  const before = index({ items: [...items, ...workers], submissions }, anchors)
  const projection = createStructuredQuestionProjection(projectStructuredOrcaCardItem)
  const cached = workers.map((_, n) => {
    const rows = before(`op-${n}`, [`worker-${n}`])
    expect(rows).toHaveLength(rowsPerWake + 1)
    return { rows, transcript: projection.transcript(rows) }
  })
  const after = index({ items: [...items, ...workers, streamingRow], submissions }, anchors)
  // A warm transcript hit skips both passes over the 26 rows for each retained operation.
  const projectionMisses = cached.filter(({ transcript }, n) => {
    const rows = after(`op-${n}`, [`worker-${n}`])
    return projection.transcript(rows) !== transcript
  })
  expect(projectionMisses).toHaveLength(0)

  const revised = { ...worker(0), revision: 2 }
  const changed = [revised, ...workers.slice(1)]
  const revisedRead = index({ items: [...items, ...changed, streamingRow], submissions }, anchors)
  expect(revisedRead('op-0', ['worker-0'])).not.toBe(cached[0]!.rows)
  expect(revisedRead('op-0', ['worker-0']).at(-1)).toBe(revised)
  expect(revisedRead('op-1', ['worker-1'])).toBe(cached[1]!.rows)

  const late = worker(size)
  const dispatches = ['worker-0', `worker-${size}`]
  expect(revisedRead('op-0', dispatches).at(-1)).toBe(revised)
  const addedRead = index(
    { items: [...items, ...changed, late, streamingRow], submissions },
    anchors
  )
  expect(addedRead('op-0', dispatches).slice(-2)).toEqual([revised, late])
  expect(addedRead('op-0', dispatches.toReversed()).slice(-2)).toEqual([late, revised])
  expect(addedRead('op-0', [`worker-${size}`])).toHaveLength(rowsPerWake + 1)
  expect(addedRead('op-0')).toHaveLength(rowsPerWake)

  const removedRead = index(
    { items: [...items, ...changed.slice(1), late, streamingRow], submissions },
    anchors
  )
  expect(removedRead('op-0', dispatches)).toHaveLength(rowsPerWake + 1)
  expect(removedRead('op-0', dispatches).at(-1)).toBe(late)
  expect(removedRead('op-1', ['worker-1'])).toBe(cached[1]!.rows)
}
