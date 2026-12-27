import { describe, expect, it } from 'vitest'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat-types'
import { foldToolMessages } from '../../tools/native-chat-tool-fold'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { storedMessageBody } from '../../../../main/native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import { nativeChatMessageSenderFields } from '../../../native-chat-message-sender-fields'
import { nativeChatTurnFold, nativeChatTurnFoldRow } from './native-chat-turn-fold'

function row(
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  from?: NativeChatMessage['from']
): NativeChatMessage {
  return { id, role, blocks: [{ type: 'text', text }], timestamp: 1, source: 'transcript', from }
}

function work(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'tool-call', name: 'Bash', input: { command: 'pwd' } }],
    timestamp: 1,
    source: 'transcript'
  }
}

const text = (value: string): NativeChatBlock => ({ type: 'text', text: value })
const call: NativeChatBlock = { type: 'tool-call', name: 'read', input: {} }
const result: NativeChatBlock = { type: 'tool-result', output: 'ok' }

const replyBoundary: NativeChatBlock = {
  type: 'text',
  text: 'orca · reply-boundary',
  providerFrame: {
    provider: 'orca',
    kind: 'reply-boundary',
    payload: { head: '', byteLength: 0, digest: '', truncated: false }
  }
}

const workerMail = {
  kind: 'agent' as const,
  senders: [
    {
      party: { address: 'agent:worker', terminalHandle: null, orcaSessionId: null },
      name: 'Worker'
    }
  ],
  orchestration: null
}

it("keeps the first reply after a person's steer, but not after an opener or another agent", () => {
  const messages = [
    row('opener', 'user', 'Do the task.'),
    row('progress', 'assistant', 'I will inspect the files.'),
    work('work-1'),
    row('steer', 'user', 'What port is that?'),
    work('work-2'),
    row('steer-reply', 'assistant', 'The port'),
    row('thought', 'reasoning', 'Checking the config.'),
    row('steer-reply-rest', 'assistant', 'is 8080.'),
    work('work-3'),
    row('delivery', 'user', 'Status?', { kind: 'agent', senders: [], orchestration: null }),
    row('delivery-reply', 'assistant', 'Still going.'),
    work('work-4'),
    row('final', 'assistant', 'The task is done.')
  ]
  const { foldedRows } = nativeChatTurnFold({
    rows: messages.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
    settledTurnKeys: new Set(['opener']),
    expandedTurnKeys: new Set()
  })
  expect(messages.filter((_, index) => !foldedRows.has(index)).map(({ id }) => id)).toEqual([
    'opener',
    'progress',
    'steer',
    'steer-reply',
    'steer-reply-rest',
    'delivery',
    'final'
  ])
})

describe('worker mail around a reply boundary', () => {
  it('keeps a completed answer when worker mail resumes the turn after the reply boundary', () => {
    const raw: NativeChatMessage[] = (
      [
        ['user', [text('Run the worker.')]],
        ['assistant', [text('Launching the worker.'), call]],
        ['tool', [result]],
        ['assistant', [text('Worker finished. All checks pass.')]],
        ['system', [replyBoundary]],
        ['user', [text('Worker reported: build is green.')]],
        ['assistant', [text('Reading the report.'), call]],
        ['tool', [result]],
        ['assistant', [text('Report integrated.')]]
      ] as const
    ).map(([role, blocks], index) => ({
      id: `m${index}`,
      role,
      blocks: [...blocks],
      timestamp: null,
      source: 'transcript',
      ...(index === 5 ? { from: workerMail } : {})
    }))

    const afterToolFold = foldToolMessages(raw)
    const fold = nativeChatTurnFold({
      rows: afterToolFold.map((row) => nativeChatTurnFoldRow(row, 't', undefined)),
      settledTurnKeys: new Set(['t']),
      expandedTurnKeys: new Set()
    })
    const visibleIds = afterToolFold
      .filter((row, index) => !fold.foldedRows.has(index) && row.id !== 'm4')
      .map((row) => row.id)
    // Main keeps pre-boundary narration visible alongside the completed answer; the boundary
    // still ends that answer, so the mail that resumed the turn and the later answer stay.
    expect(visibleIds).toEqual(['m0', 'm1', 'm3', 'm5', 'm8'])
  })

  it('folds a words answer worker mail interrupts mid-work, keeping the resumed final answer', () => {
    const raw: NativeChatMessage[] = (
      [
        ['user', [text('Ship it.')]],
        ['assistant', [text('Deploying now.'), call]],
        ['tool', [result]],
        ['user', [text('Worker reported: stage 1 done.')]],
        ['assistant', [text('Deploy finished.')]]
      ] as const
    ).map(([role, blocks], index) => ({
      id: `m${index}`,
      role,
      blocks: [...blocks],
      timestamp: null,
      source: 'transcript',
      ...(index === 3 ? { from: workerMail } : {})
    }))

    const afterToolFold = foldToolMessages(raw)
    const fold = nativeChatTurnFold({
      rows: afterToolFold.map((row) => nativeChatTurnFoldRow(row, 't', undefined)),
      settledTurnKeys: new Set(['t']),
      expandedTurnKeys: new Set()
    })
    const visibleIds = afterToolFold
      .filter((_, index) => !fold.foldedRows.has(index))
      .map((row) => row.id)
    // Mail over unfinished work folds nothing early: the narration and the resumed mail stay
    // visible, and the final answer after them stays too.
    expect(visibleIds).toEqual(['m0', 'm1', 'm3', 'm4'])
  })

  it('keeps an earlier reply directly before a reply boundary separate from a following wakeup tool call', () => {
    const raw: NativeChatMessage[] = (
      [
        ['user', [text('Check the build and report back.')]],
        ['assistant', [text('Started the check; will follow up.')]],
        ['system', [replyBoundary]],
        ['assistant', [call]],
        ['assistant', [text('Build succeeded.')]]
      ] as const
    ).map(([role, blocks], index) => ({
      id: `m${index}`,
      role,
      blocks: [...blocks],
      timestamp: null,
      source: 'transcript'
    }))

    const afterToolFold = foldToolMessages(raw)
    expect(afterToolFold.find((row) => row.id === 'm1')?.blocks).toEqual([
      text('Started the check; will follow up.')
    ])

    const fold = nativeChatTurnFold({
      rows: afterToolFold.map((row) => nativeChatTurnFoldRow(row, 't', undefined)),
      settledTurnKeys: new Set(['t']),
      expandedTurnKeys: new Set()
    })
    const visibleIds = afterToolFold
      .filter((row, index) => !fold.foldedRows.has(index) && row.id !== 'm2')
      .map((row) => row.id)
    expect(visibleIds).toEqual(['m0', 'm1', 'm4'])
  })

  it('keeps the same answers when the reloaded mail row comes back from the journal storage', () => {
    const raw: NativeChatMessage[] = (
      [
        ['user', [text('Run the worker.')]],
        ['assistant', [text('Launching the worker.'), call]],
        ['tool', [result]],
        ['assistant', [text('Worker finished. All checks pass.')]],
        ['system', [replyBoundary]],
        ['user', [text('Worker reported: build is green.')]],
        ['assistant', [text('Reading the report.'), call]],
        ['tool', [result]],
        ['assistant', [text('Report integrated.')]]
      ] as const
    ).map(([role, blocks], index) => ({
      id: `m${index}`,
      role,
      blocks: [...blocks],
      timestamp: null,
      source: 'transcript',
      ...(index === 5 ? { from: workerMail } : {})
    }))

    // The journal's storage keeps only the keys it declares, and a reader rebuilds each chat row
    // through the sender-field projection; the fold must hold on those shapes, not just live ones.
    // The host wrote the reply boundary before the mail, and it survives the same roundtrip.
    const reloaded = raw.map((row) => {
      const body = storedMessageBody.parse(JSON.parse(JSON.stringify({ ...row, kind: 'message' })))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the storage schema admits any role string; these rows carry the chat's own roles.
      const role = body.role as NativeChatMessage['role']
      const withSender = {
        ...row,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: storedMessageBody parses exactly the storage shape of a journal message body.
        ...nativeChatMessageSenderFields(body as AgentJournalRenderItem['body'], role)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the spread keeps the fixture's chat row and adds the projected sender fields.
      return withSender as NativeChatMessage
    })

    const afterToolFold = foldToolMessages(reloaded)
    const fold = nativeChatTurnFold({
      rows: afterToolFold.map((row) => nativeChatTurnFoldRow(row, 't', undefined)),
      settledTurnKeys: new Set(['t']),
      expandedTurnKeys: new Set()
    })
    const visibleIds = afterToolFold
      .filter((row, index) => !fold.foldedRows.has(index) && row.id !== 'm4')
      .map((row) => row.id)
    // The boundary keeps the completed answer across the reload exactly as live, with main's
    // narration row visible beside it.
    expect(visibleIds).toEqual(['m0', 'm1', 'm3', 'm5', 'm8'])
  })
})
