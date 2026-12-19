import { describe, expect, it } from 'vitest'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat-types'
import { foldToolMessages } from '../../tools/native-chat-tool-fold'
import { structuredAgentSessionStatusBlock } from '../../../agent-session/view/structured-agent-session-status-block'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../notices/native-chat-notice'
import { claudeUncheckedActionsFailureWords } from '../notices/claude-unchecked-actions-result'
import {
  CLAUDE_UNCHECKED_REPLY,
  CLAUDE_UNCHECKED_RESULT,
  claudeResultStatusRow
} from '../notices/claude-unchecked-actions-result.test-fixture'
import { isWordlessProviderFrameBlock } from '../notices/native-chat-provider-frame-summary'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../turns/native-chat-turn-membership'
import {
  nativeChatTurnAnswerRows,
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from './native-chat-turn-fold'

function foldedRows(turn: readonly [NativeChatMessage['role'], NativeChatBlock[]][]): number[] {
  const rows = turn.map(([role, blocks], index) =>
    nativeChatTurnFoldRow(
      { id: `m${index}`, role, blocks, timestamp: null, source: 'transcript' },
      't',
      undefined
    )
  )
  const fold = nativeChatTurnFold({
    rows,
    settledTurnKeys: new Set(['t']),
    expandedTurnKeys: new Set()
  })
  return [...fold.foldedRows].sort((a, b) => a - b)
}

const text = (value: string): NativeChatBlock => ({ type: 'text', text: value })
const call: NativeChatBlock = { type: 'tool-call', name: 'read', input: {} }
const result: NativeChatBlock = { type: 'tool-result', output: 'ok' }

it('keeps narration visible without treating it as the turn answer', () => {
  const narration: NativeChatBlock = {
    type: 'text',
    text: 'Run the setup script.',
    presentation: 'narration'
  }
  const messages: NativeChatMessage[] = [
    {
      id: 'prompt',
      role: 'user',
      blocks: [text('Check the setup.')],
      timestamp: null,
      source: 'transcript'
    },
    {
      id: 'progress',
      role: 'assistant',
      blocks: [narration, { ...call, callId: 'setup' }],
      timestamp: null,
      source: 'transcript'
    },
    {
      id: 'command',
      role: 'assistant',
      blocks: [{ ...call, callId: 'verify' }],
      timestamp: null,
      source: 'transcript'
    },
    {
      id: 'results',
      role: 'tool',
      blocks: [
        { ...result, callId: 'setup' },
        { ...result, callId: 'verify' }
      ],
      timestamp: null,
      source: 'transcript'
    },
    {
      id: 'answer',
      role: 'assistant',
      blocks: [text('Setup is complete.')],
      timestamp: null,
      source: 'transcript'
    }
  ]
  const journal: NativeChatTurnJournal = {
    submissions: [],
    items: [
      {
        itemId: 'turn',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'turn', turnId: 'provider-turn', state: 'completed', userItemId: 'prompt' }
      },
      ...messages.map(({ id, role, blocks }, index) => ({
        itemId: id,
        revision: 1,
        sequence: index + 2,
        observedAt: index + 2,
        turnScope: { kind: 'turn' as const, turnItemId: 'turn' },
        body: { kind: 'message' as const, role, blocks }
      }))
    ]
  }
  messages.forEach((message, index) => {
    message.journalPosition = { sequence: index + 2, index: 0 }
  })
  const projected = foldToolMessages(messages)
  const { turnKeys } = nativeChatTurnMembership(projected, journal)
  const rows = projected.map((message, index) =>
    nativeChatTurnFoldRow(message, turnKeys[index], undefined, true)
  )
  const fold = nativeChatTurnFold({
    rows,
    settledTurnKeys: new Set(['prompt']),
    expandedTurnKeys: new Set()
  })
  expect(
    projected.filter((_, index) => !fold.foldedRows.has(index)).map((row) => row.blocks)
  ).toEqual([[text('Check the setup.')], [narration], [text('Setup is complete.')]])
  expect(
    projected.filter((_, index) => fold.foldedRows.has(index)).map((row) => row.blocks)
  ).toEqual([
    [
      { ...call, callId: 'setup' },
      { ...call, callId: 'verify' },
      { ...result, callId: 'setup' },
      { ...result, callId: 'verify' }
    ]
  ])
  const row = nativeChatTurnFoldRow(
    {
      id: 'progress',
      role: 'assistant',
      blocks: [narration],
      timestamp: null,
      source: 'transcript'
    },
    't',
    undefined,
    true
  )
  expect([...nativeChatTurnAnswerRows([row])]).toEqual([])
})

const advisor = (note: string): NativeChatBlock => ({
  type: 'text',
  text: note,
  presentation: NATIVE_CHAT_ADVISOR_PRESENTATION
})

const replyBoundary: NativeChatBlock = {
  type: 'text',
  text: 'orca · reply-boundary',
  providerFrame: {
    provider: 'orca',
    kind: 'reply-boundary',
    payload: { head: '', byteLength: 0, digest: '', truncated: false }
  }
}

const subagentGroup: NativeChatBlock = {
  type: 'subagent-group',
  groupId: 't',
  agents: [{ id: 'sub-1', label: 'Worker', state: 'completed' }]
}

describe('nativeChatTurnFold', () => {
  // Rows as the chat paints them: the host's status row through the shared projection.
  const uncheckedRow = structuredAgentSessionStatusBlock(
    claudeResultStatusRow(CLAUDE_UNCHECKED_RESULT, claudeUncheckedActionsFailureWords())
  )
  const legacyUncheckedRow = structuredAgentSessionStatusBlock(
    claudeResultStatusRow(CLAUDE_UNCHECKED_RESULT, { text: CLAUDE_UNCHECKED_REPLY })
  )
  const apiErrorResult = {
    ...CLAUDE_UNCHECKED_RESULT,
    terminal_reason: 'api_error',
    result: 'API Error: 529 Overloaded',
    errors: undefined
  }
  const apiErrorRow = structuredAgentSessionStatusBlock(
    claudeResultStatusRow(apiErrorResult, { text: apiErrorResult.result })
  )

  it.each([
    ['the host writes now', uncheckedRow],
    ['older hosts wrote', legacyUncheckedRow]
  ])('keeps a finished reply visible beside the unchecked-actions notice %s', (_label, notice) => {
    expect(notice.failure?.kind).toBe('permissionCheckUnavailable')
    const turn = (rows: [NativeChatMessage['role'], NativeChatBlock[]][]) =>
      foldedRows([['user', [text('Ship it.')]], ...rows])
    expect(
      turn([
        ['assistant', [text('Running the deploy.'), call]],
        ['tool', [result]],
        ['assistant', [text(CLAUDE_UNCHECKED_REPLY)]],
        ['system', [notice]]
      ])
    ).toEqual([1, 2])
    expect(
      turn([
        ['assistant', [text(CLAUDE_UNCHECKED_REPLY)]],
        ['system', [notice]]
      ])
    ).toEqual([])
  })

  it('still ends an API-error turn on its error, folding the words before it', () => {
    expect(
      foldedRows([
        ['user', [text('Ship it.')]],
        ['assistant', [text('Running the deploy.'), call]],
        ['tool', [result]],
        ['assistant', [text('Deploying now.')]],
        ['system', [apiErrorRow]]
      ])
    ).toEqual([1, 2, 3])
  })

  it('keeps a words reply right before an advisor card and folds narration that work followed', () => {
    expect(
      foldedRows([
        ['user', [text('Fix it.')]],
        ['assistant', [text('Reading first.'), call]],
        ['tool', [result]],
        ['system', [advisor('Reviewer (concern): check callers')]],
        ['assistant', [text('Fixed, callers included.')]],
        ['system', [advisor('Reviewer (blocker): run the tests')]],
        ['assistant', [call]],
        ['tool', [result]],
        ['assistant', [text('Tests pass.')]]
      ])
    ).toEqual([1, 2, 3, 5, 6, 7])
  })

  it('keeps an earlier visible reply before an in-turn wakeup boundary without folding wakeup tools into it', () => {
    const raw: NativeChatMessage[] = (
      [
        ['user', [text('Run Worker and report back.')]],
        ['assistant', [text('Launching Worker.')]],
        ['assistant', [call]],
        ['assistant', [text('Started Worker; will report back.')]],
        ['assistant', [subagentGroup]],
        ['system', [replyBoundary]],
        ['assistant', [call]],
        ['assistant', [text('Worker finished with 99.')]]
      ] as const
    ).map(([role, blocks], index) => ({
      id: `m${index}`,
      role,
      blocks: [...blocks],
      timestamp: null,
      source: 'transcript'
    }))

    // Clients that predate the boundary hide it as they do any wordless provider frame.
    expect(isWordlessProviderFrameBlock(replyBoundary)).toBe(true)

    // Tool folding must not absorb the wakeup's tool call (m6) into the earlier reply (m3).
    const afterToolFold = foldToolMessages(raw)
    const firstReply = afterToolFold.find((row) => row.id === 'm3')
    expect(firstReply?.blocks).toEqual([text('Started Worker; will report back.')])

    const fold = nativeChatTurnFold({
      rows: afterToolFold.map((row) => nativeChatTurnFoldRow(row, 't', undefined)),
      settledTurnKeys: new Set(['t']),
      expandedTurnKeys: new Set()
    })
    const visibleIds = afterToolFold
      .filter((row, index) => !fold.foldedRows.has(index) && row.id !== 'm5')
      .map((row) => row.id)
    // User prompt (m0), first visible reply (m3), subagent roster (m4), and wakeup reply (m7) stay visible.
    // Pre-tool narration (m1, which absorbed m2) and wakeup tool call (m6) fold behind the turn bar.
    expect(visibleIds).toEqual(['m0', 'm3', 'm4', 'm7'])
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
})
