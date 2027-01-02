import type {
  AgentSessionHistoryRequest,
  AgentSessionHistoryResult
} from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { WorkerDockSnapshot } from '#shared/orchestration/dock/worker-dock'
import Database from '../../../../../src/main/sqlite/sync-database'
import { runJournalTransaction } from '../../../../../src/main/native-chat/agent-session-journal/database/journal-database'
import { migrateJournalDomainSchema } from '../../../../../src/main/native-chat/agent-session-journal/database/journal-domain-schema'
import { readJournalDomainHistoryPage } from '../../../../../src/main/native-chat/agent-session-journal/history/journal-domain-history-page'
import { writeJournalDomainCurrentItem } from '../../../../../src/main/native-chat/agent-session-journal/items/journal-domain-current-item'

export type SlowChatPolicy = {
  gated: boolean
  includeWorkerDockOnCurrent: boolean
  gateTailHistory?: boolean
  useRealHostSizing?: boolean
}

export type HistoryGate = {
  readonly id: number
  readonly sessionId: string
  readonly direction: string
  readonly segment: number
  release: () => void
}

export type SubscribeGate = {
  readonly id: number
  readonly sessionId: string
  emitCurrent: (options?: { withWorkerDock?: boolean }) => void
  emitDelta: (items?: readonly Record<string, unknown>[]) => void
  disconnect: () => void
  readonly isClosed: () => boolean
}

export type WorkerDockGate = {
  readonly attempt: number
  emitRunningWorkers: (count?: number) => void
  close: () => void
}

export type SlowChatHostEvent = { at: number; event: string; detail?: Record<string, unknown> }

export type SeededJournal = {
  db: Database.Database
  epoch: string
  tip: number
  latestTurn: { itemId: string; observedAt: number; turn: Record<string, unknown> }
  rowsBySegment: (sessionId: string, segment: number) => Record<string, unknown>[]
  rowsAfter: (sessionId: string, sequence: number, limit?: number) => Record<string, unknown>[]
  readHistory: (request: AgentSessionHistoryRequest) => AgentSessionHistoryResult
}

const ARCHIVE_SENDER_ID = '68003212-38aa-4871-b091-7b68c56283dc'

function parseRowJson(rowJson: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(rowJson)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Seeded journal row is not an object')
  }
  return Object.fromEntries(Object.entries(parsed))
}

export function seedSlowChatJournal(
  dbPath: string,
  atlasSessionId: string,
  notebookSessionId: string
): SeededJournal {
  const db = new Database(dbPath)
  migrateJournalDomainSchema(db)
  db.exec(
    'CREATE TABLE journal_rows(session_id TEXT, epoch TEXT, seq INTEGER, ts INTEGER, row_json TEXT, segment INTEGER, PRIMARY KEY(session_id, epoch, seq))'
  )
  const insert = db.prepare('INSERT INTO journal_rows VALUES(?, ?, ?, ?, ?, ?)')
  const epoch = '5c01f79b-04b2-4278-b85e-e9620ad2be61'
  const start = Date.now() - 86_400_000
  let seq = 0
  let segment = 3
  const domainRows: { sessionId: string; item: Record<string, unknown> }[] = []

  const addRow = (
    sessionId: string,
    body: Record<string, unknown>,
    itemId = `row-${seq + 1}`,
    turnScope: Record<string, unknown> = { kind: 'thread' }
  ): Record<string, unknown> => {
    const item = {
      itemId,
      revision: 1,
      body,
      sequence: ++seq,
      observedAt: start + seq * 1000,
      turnScope
    }
    insert.run(sessionId, epoch, seq, item.observedAt, JSON.stringify(item), segment)
    if (segment >= 0) {
      domainRows.push({ sessionId, item })
    }
    return item
  }

  const msg = (role: 'user' | 'assistant', text: string): Record<string, unknown> => ({
    kind: 'message',
    role,
    blocks: [{ type: 'text', text }]
  })
  const archiveFrom = {
    kind: 'agent',
    senders: [
      {
        name: 'Archive',
        agent: 'claude',
        relation: 'none',
        party: {
          address: `orca_session_id:${ARCHIVE_SENDER_ID}`,
          orcaSessionId: ARCHIVE_SENDER_ID,
          terminalHandle: null
        }
      }
    ],
    orchestration: null
  }
  const addMail = (count: number): void => {
    for (let i = 0; i < count; i += 1) {
      addRow(atlasSessionId, { ...msg('user', `Checked collection ${seq + 1}`), from: archiveFrom })
    }
  }

  for (let i = 1; i <= 18; i += 1) {
    addRow(atlasSessionId, msg('user', `Review collection ${i}`))
    addRow(
      atlasSessionId,
      msg(
        'assistant',
        `The inventory is complete. Every entry has a date and a location. The archive now includes the field notes and the catalog for collection ${i}.`
      )
    )
    if (i === 15) {
      const base = {
        uid: 'archive-waiting-pill',
        number: 1,
        title: 'Waiting pill check',
        status: 'needs_you'
      }
      addRow(
        atlasSessionId,
        {
          kind: 'bot-item-note',
          noteId: 'offscreen-needs-you-note',
          by: 'bot',
          entries: [
            { ...base, from: 'working', event: 'status' },
            { ...base, event: 'commented', text: 'Confirm archive index?' }
          ]
        },
        'offscreen-needs-you'
      )
    }
  }
  addMail(6)

  segment = 2
  addMail(23)
  for (let i = 1; i <= 6; i += 1) {
    addRow(
      atlasSessionId,
      {
        kind: 'status',
        presentation: 'automation-result',
        text: 'Archive check',
        automationResult: {
          automationId: 'archive',
          automationName: 'Archive check',
          botName: 'Atlas',
          runId: `run-${i}`,
          trigger: 'schedule',
          outcome: 'couldNotFinish',
          result: 'No changes recorded.',
          at: start + i * 1000
        }
      },
      `scheduled-${i}`
    )
  }
  addMail(13)

  segment = 1
  addMail(39)
  const quietTurn = addRow(
    atlasSessionId,
    {
      kind: 'turn',
      turnId: 'index',
      state: 'completed',
      outcome: 'success',
      userItemId: 'quiet',
      startedAt: start + seq * 1000,
      completedAt: start + (seq + 2) * 1000
    },
    'quiet'
  )

  segment = 0
  addRow(
    atlasSessionId,
    { kind: 'tool-call', name: 'Read', input: { file_path: 'catalog.md' }, state: 'completed' },
    'read-catalog',
    { kind: 'turn', turnItemId: 'quiet' }
  )
  addMail(9)
  const tip = seq

  segment = -1
  addMail(1)
  const question = { id: 'selection', text: 'Which collection should we review next?' }
  addRow(atlasSessionId, {
    kind: 'bot-item-note',
    noteId: 'question',
    by: 'bot',
    entries: [
      {
        uid: 'archive',
        number: 1,
        title: 'Choose a collection',
        status: 'needs_you',
        event: 'commented',
        text: question.text,
        question
      }
    ]
  })
  addMail(4)

  const nbItem = {
    itemId: 'notebook-1',
    revision: 1,
    body: msg('assistant', 'Notebook ready for attachments.'),
    sequence: 1,
    observedAt: start + 1000,
    turnScope: { kind: 'thread' }
  }
  insert.run(notebookSessionId, epoch, 1, nbItem.observedAt, JSON.stringify(nbItem), 0)
  domainRows.push({ sessionId: notebookSessionId, item: nbItem })

  const insertState = db.prepare(
    'INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence) VALUES(?, ?, ?, ?, 1)'
  )
  runJournalTransaction(db, () => {
    insertState.run(atlasSessionId, 'slow-chat-lab', epoch, tip)
    insertState.run(notebookSessionId, 'slow-chat-lab', epoch, 1)
    for (const row of domainRows) {
      writeJournalDomainCurrentItem(
        db,
        { sessionId: row.sessionId, epoch },
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seeded journal rows match AgentJournalRenderItem.
          item: row.item as AgentJournalRenderItem,
          hidden: false,
          ownerFence: 1
        }
      )
    }
  })

  const readSeg = db.prepare(
    'SELECT row_json FROM journal_rows WHERE session_id = ? AND segment = ? ORDER BY seq'
  )

  const readAfter = db.prepare(
    'SELECT row_json FROM journal_rows WHERE session_id = ? AND segment >= 0 AND seq > ? ORDER BY seq LIMIT ?'
  )
  const parseRows = (rows: unknown[]) =>
    rows.map((row) => {
      if (
        !row ||
        typeof row !== 'object' ||
        !('row_json' in row) ||
        typeof row.row_json !== 'string'
      ) {
        throw new Error('Missing journal row')
      }
      return parseRowJson(row.row_json)
    })
  return {
    db,
    epoch,
    tip,
    latestTurn: {
      itemId: String(quietTurn.itemId),
      observedAt: Number(quietTurn.observedAt),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seeded turn body above.
      turn: quietTurn.body as Record<string, unknown>
    },
    rowsBySegment: (sessionId, seg) => parseRows(readSeg.all(sessionId, seg)),
    rowsAfter: (sessionId, sequence, limit = -1) =>
      parseRows(readAfter.all(sessionId, sequence, limit)),
    readHistory: (request) =>
      readJournalDomainHistoryPage(db, {
        ...request,
        scope: 'every-agent',
        rowReplay: false,
        reader: { form: 'client' }
      })
  }
}

export function buildRunningWorkersSnapshot(
  party: string,
  count: number,
  includeRows: boolean,
  revision: number
): WorkerDockSnapshot {
  const now = Date.now()
  const rows = Array.from({ length: count }, (_, idx) => ({
    kind: 'worker' as const,
    id: `worker-${idx + 1}`,
    dispatchId: `dispatch-${idx + 1}`,
    source: party,
    name: `Archive worker ${idx + 1}`,
    title: `Indexing collection ${idx + 1}`,
    agent: 'claude',
    model: null,
    state: 'running' as const,
    changedAt: now - (idx + 1) * 1000,
    startedAt: now - 5000 - (idx + 1) * 1000,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }))
  return {
    revision,
    hostNow: now,
    currentOnly: true,
    expired: false,
    identities: rows.map((r) => ({ ...r, hasModel: false })),
    rows: includeRows ? rows : [],
    anchor: null
  }
}
