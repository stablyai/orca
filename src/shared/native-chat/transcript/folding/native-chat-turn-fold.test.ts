import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../agent-session/journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from '../../../agent-session/view/structured-agent-session-projection'
import type { NativeChatMessage } from '../../native-chat-types'
import { projectNativeChatTranscriptMessages } from '../native-chat-transcript-projection'
import { nativeChatTurnMembership } from '../turns/native-chat-turn-membership'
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

const answer = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

const toolCall = (callId: string): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'Read',
  input: { file_path: 'README.md' },
  callId,
  state: 'completed'
})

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

it('keeps a tool call on its own turn when the agent starts two turns in a row by itself', () => {
  const bodies: [string, string | null, AgentJournalItemBody][] = [
    ['turn-1', null, { kind: 'turn', turnId: '1', state: 'completed', userItemId: 'turn-1' }],
    ['call-1', 'turn-1', toolCall('call-1')],
    ['answer-1', 'turn-1', answer('First answer')],
    ['turn-2', null, { kind: 'turn', turnId: '2', state: 'completed', userItemId: 'turn-2' }],
    ['call-2', 'turn-2', toolCall('call-2')],
    ['answer-2', 'turn-2', answer('Second answer')]
  ]
  const items = bodies.map(([itemId, turnItemId, body], index) => ({
    itemId,
    sequence: index + 1,
    revision: 1,
    observedAt: 1,
    body,
    turnScope: turnItemId ? ({ kind: 'turn', turnItemId } as const) : ({ kind: 'thread' } as const)
  }))
  const rows = projectNativeChatTranscriptMessages(projectStructuredItemsToNativeChat(items))
  const { turnKeys } = nativeChatTurnMembership(rows, { items, submissions: [] })
  expect(
    rows.map(({ blocks }, index) => [
      turnKeys[index],
      blocks.flatMap((block) =>
        block.type === 'text' ? [block.text] : block.type === 'tool-call' ? [block.callId] : []
      )
    ])
  ).toEqual([
    ['turn-1', ['call-1']],
    ['turn-1', ['First answer']],
    ['turn-2', ['call-2']],
    ['turn-2', ['Second answer']]
  ])
})

function toolCallRow(
  id: string,
  state: 'completed' | 'failed',
  isError = false
): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [
      { type: 'tool-call', callId: id, name: 'execute', input: { command: id }, state },
      ...(isError
        ? [{ type: 'tool-result' as const, callId: id, output: 'boom', isError: true }]
        : [])
    ],
    timestamp: 1,
    source: 'transcript'
  }
}

it('keeps trailing unrecovered failed tool calls visible below earlier prose while folding recovered ones', () => {
  const trailing = [
    row('opener', 'user', 'Run the checks.'),
    row('status', 'assistant', 'Waiting for checks to finish.'),
    toolCallRow('ok-after-prose', 'completed'),
    toolCallRow('fail-1', 'failed'),
    toolCallRow('fail-2', 'completed', true)
  ]
  const trailingFold = nativeChatTurnFold({
    rows: trailing.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
    settledTurnKeys: new Set(['opener']),
    expandedTurnKeys: new Set()
  })
  expect(
    trailing.filter((_, index) => !trailingFold.foldedRows.has(index)).map(({ id }) => id)
  ).toEqual(['opener', 'status', 'fail-1', 'fail-2'])

  const recoveredByTool = [
    row('opener', 'user', 'Run the checks.'),
    row('status', 'assistant', 'Waiting for checks to finish.'),
    toolCallRow('fail-recovered', 'failed'),
    toolCallRow('ok-final', 'completed')
  ]
  const recoveredToolFold = nativeChatTurnFold({
    rows: recoveredByTool.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
    settledTurnKeys: new Set(['opener']),
    expandedTurnKeys: new Set()
  })
  expect(
    recoveredByTool
      .filter((_, index) => !recoveredToolFold.foldedRows.has(index))
      .map(({ id }) => id)
  ).toEqual(['opener', 'status'])

  const recoveredByReply = [
    row('opener', 'user', 'Run the checks.'),
    row('status', 'assistant', 'Waiting for checks to finish.'),
    toolCallRow('fail-before-reply', 'failed'),
    row('final', 'assistant', 'Fixed the failing check.')
  ]
  const recoveredReplyFold = nativeChatTurnFold({
    rows: recoveredByReply.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
    settledTurnKeys: new Set(['opener']),
    expandedTurnKeys: new Set()
  })
  expect(
    recoveredByReply
      .filter((_, index) => !recoveredReplyFold.foldedRows.has(index))
      .map(({ id }) => id)
  ).toEqual(['opener', 'final'])
})
