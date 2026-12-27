import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { foldToolMessages } from '../../tools/native-chat-tool-fold'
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

it('keeps narration visible while the calls around it fold behind the answer', () => {
  const messages = foldToolMessages([
    row('opener', 'user', 'Check the setup.'),
    work('work-1'),
    {
      ...row('narration', 'assistant', ''),
      blocks: [{ type: 'text', text: 'Run the setup script.', presentation: 'narration' }]
    },
    work('work-2'),
    row('final', 'assistant', 'Setup is complete.')
  ])
  const { foldedRows } = nativeChatTurnFold({
    rows: messages.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
    settledTurnKeys: new Set(['opener']),
    expandedTurnKeys: new Set()
  })
  expect(messages.filter((_, index) => !foldedRows.has(index)).map(({ id }) => id)).toEqual([
    'opener',
    'narration',
    'final'
  ])
})
