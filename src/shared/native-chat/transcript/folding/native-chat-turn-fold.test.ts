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

it('folds only successful worker commands with their own step, including its frozen fallback', () => {
  const start = 'orca orchestration worker-start --spec "read `a && b`"'
  const messages: NativeChatMessage[] = []
  for (const [id, label, state] of [
    ['start', start, 'done'],
    ['wait', 'orca orchestration check --wait', 'done'],
    ['failed', start, 'blocked'],
    ['mixed', `npm test && ${start}`, 'done'],
    ['late', start, 'done'],
    ['brief', 'orca orchestration worker-start --spec "$(cat brief.md)"', 'done'],
    ['subshell', `( ${start} )`, 'done'],
    ['pipe', `cat brief.md | ${start}`, 'done']
  ] as const) {
    messages.push({
      ...work(id),
      blocks: [{ type: 'tool-call', name: 'execute', callId: id, input: { command: label } }]
    })
    const task = row(`task-${id}`, 'system', 'Report')
    task.blocks.push({
      type: 'background-task',
      taskId: id,
      parentToolUseId: id,
      label,
      state,
      kind: 'command',
      summary: 'Report'
    })
    messages.push(task)
  }
  const rows = messages.map((message) =>
    nativeChatTurnFoldRow(message, message.id === 'task-late' ? 'next' : 'turn', undefined)
  )
  const visible = (expandedTurnKeys: Set<string>) => {
    const { foldedRows } = nativeChatTurnFold({
      rows,
      settledTurnKeys: new Set(['turn', 'next']),
      expandedTurnKeys
    })
    return messages.filter((_, index) => !foldedRows.has(index)).map((message) => message.id)
  }
  expect(visible(new Set())).toEqual([
    'task-failed',
    'task-mixed',
    'task-late',
    'task-subshell',
    'task-pipe'
  ])
  expect(visible(new Set(['turn']))).toEqual([
    'start',
    'wait',
    'failed',
    'task-failed',
    'mixed',
    'task-mixed',
    'late',
    'task-late',
    'brief',
    'subshell',
    'task-subshell',
    'pipe',
    'task-pipe'
  ])
})
