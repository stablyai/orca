// Seeded SQLite journal and worker-dock snapshot builders for the slow paired Home Chat E2E host.
import { DatabaseSync } from 'node:sqlite'
import type { WorkerDockSnapshot } from '#shared/orchestration/dock/worker-dock'

export type SlowChatPolicy = {
  /** When true, history/subscribe/workerDock calls wait on test-controlled deferred gates. */
  gated: boolean
  /** When true, include workerDock presence on emitted current frames to trigger workerDockSubscribe. */
  includeWorkerDockOnCurrent: boolean
  /** When true, gate tail history calls as well as before history calls. */
  gateTailHistory?: boolean
}

export type HistoryGate = {
  readonly id: number
  readonly sessionId: string
  readonly direction: string
  readonly segment: number
  readonly anchorSequence: number | null
  readonly receivedAt: number
  release: () => void
  reject: (error: Error) => void
}

export type SubscribeGate = {
  readonly id: number
  readonly sessionId: string
  readonly cursorSequence: number | null
  readonly receivedAt: number
  emitCurrent: (options?: { withWorkerDock?: boolean }) => void
  emitDelta: (items?: readonly Record<string, unknown>[]) => void
  disconnect: () => void
  readonly isClosed: () => boolean
}

export type WorkerDockGate = {
  readonly attempt: number
  readonly party: string
  readonly includeRows: boolean
  readonly receivedAt: number
  emitRunningWorkers: (count?: number) => void
  close: () => void
}

export type SlowChatHostEvent = {
  at: number
  event: string
  detail?: Record<string, unknown>
}

export type SeededJournal = {
  db: DatabaseSync
  epoch: string
  tip: number
  latestTurn: { itemId: string; observedAt: number; turn: Record<string, unknown> }
  rowsBySegment: (sessionId: string, segment: number) => Record<string, unknown>[]
  nextDeltaSequence: () => number
  makeNeedsYouRow: (
    questionId: string,
    text: string,
    status: 'needs_you' | 'resolved'
  ) => Record<string, unknown>
}

const ARCHIVE_SENDER_ID = '68003212-38aa-4871-b091-7b68c56283dc'

export function seedSlowChatJournal(
  dbPath: string,
  atlasSessionId: string,
  notebookSessionId: string
): SeededJournal {
  const db = new DatabaseSync(dbPath)
  db.exec(
    'CREATE TABLE journal_rows(session_id TEXT, epoch TEXT, seq INTEGER, ts INTEGER, row_json TEXT, segment INTEGER, PRIMARY KEY(session_id, epoch, seq))'
  )
  const insert = db.prepare('INSERT INTO journal_rows VALUES(?, ?, ?, ?, ?, ?)')
  const epoch = '5c01f79b-04b2-4278-b85e-e9620ad2be61'
  const start = Date.now() - 86_400_000
  let seq = 0
  let segment = 3

  function addRow(
    sessionId: string,
    body: Record<string, unknown>,
    itemId = `row-${seq + 1}`,
    turnScope: Record<string, unknown> = { kind: 'thread' }
  ): Record<string, unknown> {
    const item = {
      itemId,
      revision: 1,
      body,
      sequence: ++seq,
      observedAt: start + seq * 1000,
      turnScope
    }
    insert.run(sessionId, epoch, seq, item.observedAt, JSON.stringify(item), segment)
    return item
  }

  const message = (role: 'user' | 'assistant', text: string): Record<string, unknown> => ({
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
      addRow(atlasSessionId, {
        ...message('user', `Checked collection ${seq + 1}`),
        from: archiveFrom
      })
    }
  }

  for (let i = 1; i <= 18; i += 1) {
    addRow(atlasSessionId, message('user', `Review collection ${i}`))
    addRow(
      atlasSessionId,
      message(
        'assistant',
        `The inventory is complete. Every entry has a date and a location. The archive now includes the field notes and the catalog for collection ${i}.`
      )
    )
    if (i === 15) {
      // Offscreen (~250px above viewport) yet inside the 2-screen kept page on return; powers Needs-you pill checks.
      addRow(
        atlasSessionId,
        {
          kind: 'bot-item-note',
          noteId: 'offscreen-needs-you-note',
          by: 'bot',
          entries: [
            {
              uid: 'archive-waiting-pill',
              number: 1,
              title: 'Waiting pill check',
              status: 'needs_you',
              from: 'working',
              event: 'status'
            },
            {
              uid: 'archive-waiting-pill',
              number: 1,
              title: 'Waiting pill check',
              status: 'needs_you',
              event: 'commented',
              text: 'Confirm archive index?'
            }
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
  let dynamicSeq = seq

  // Minimal Notebook session so switching between bots and uploading attachments stays fast.
  const nbItem = {
    itemId: 'notebook-1',
    revision: 1,
    body: message('assistant', 'Notebook ready for attachments.'),
    sequence: 1,
    observedAt: start + 1000,
    turnScope: { kind: 'thread' }
  }
  insert.run(notebookSessionId, epoch, 1, nbItem.observedAt, JSON.stringify(nbItem), 0)

  const readStmt = db.prepare(
    'SELECT row_json FROM journal_rows WHERE session_id = ? AND segment = ? ORDER BY seq'
  )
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
    rowsBySegment: (sessionId, seg) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite stores serialized objects inserted above.
      (readStmt.all(sessionId, seg) as { row_json: string }[]).map((row) => {
        const parsed: unknown = JSON.parse(row.row_json)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Seeded journal row is not an object')
        }
        return Object.fromEntries(Object.entries(parsed))
      }),
    nextDeltaSequence: () => ++dynamicSeq,
    makeNeedsYouRow: (questionId, text, status) => {
      const s = ++dynamicSeq
      return {
        itemId: `needs-you-${questionId}`,
        revision: status === 'needs_you' ? 1 : 2,
        sequence: s,
        observedAt: Date.now(),
        turnScope: { kind: 'thread' },
        body: {
          kind: 'bot-item-note',
          noteId: `note-${questionId}`,
          by: 'bot',
          entries: [
            {
              uid: `ask-${questionId}`,
              number: 2,
              title: 'Waiting check',
              status,
              event: status === 'needs_you' ? 'commented' : 'answered',
              text,
              question: { id: questionId, text }
            }
          ]
        }
      }
    }
  }
}

export function buildRunningWorkersSnapshot(
  party: string,
  count: number,
  includeRows: boolean,
  revision: number
): WorkerDockSnapshot {
  const now = Date.now()
  const rows = Array.from({ length: count }, (_, idx) => {
    const num = idx + 1
    return {
      kind: 'worker' as const,
      id: `worker-${num}`,
      dispatchId: `dispatch-${num}`,
      source: party,
      name: `Archive worker ${num}`,
      title: `Indexing collection ${num}`,
      agent: 'claude',
      model: null,
      state: 'running' as const,
      changedAt: now - num * 1000,
      startedAt: now - 5000 - num * 1000,
      reason: null,
      settlement: null,
      resultId: null,
      stoppable: true,
      ownerActionsAvailable: true
    }
  })
  return {
    revision,
    hostNow: now,
    currentOnly: true,
    expired: false,
    identities: rows.map((row) => ({
      kind: row.kind,
      id: row.id,
      dispatchId: row.dispatchId,
      state: row.state,
      changedAt: row.changedAt,
      ownerActionsAvailable: row.ownerActionsAvailable,
      settlement: row.settlement,
      hasModel: false
    })),
    rows: includeRows ? rows : [],
    anchor: null
  }
}
