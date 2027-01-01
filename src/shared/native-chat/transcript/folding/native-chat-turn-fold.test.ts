import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_REPLY_BOUNDARY_FRAME } from '../../../agent-session/journal/agent-session-reply-boundary'
import { projectStructuredItemsToNativeChat } from '../../../agent-session/view/structured-agent-session-projection'
import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  type NativeChatMessage,
  type NativeChatTextBlock,
  type NativeChatToolCallBlock
} from '../../native-chat-types'
import { projectNativeChatTranscriptMessages } from '../native-chat-transcript-projection'
import type { AgentTurnOutcome } from '../../../agent-status/lifecycle/agent-turn-outcome'
import { nativeChatStoppedTurnKeys } from '../turns/native-chat-turn-status'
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

type TurnItem = [itemId: string, turnItemId: string | null, body: AgentJournalItemBody]

function projectTurnItems(bodies: TurnItem[]) {
  const items = bodies.map(([itemId, turnItemId, body], index) => ({
    itemId,
    sequence: index + 1,
    revision: 1,
    observedAt: 1,
    body,
    turnScope: turnItemId ? ({ kind: 'turn', turnItemId } as const) : ({ kind: 'thread' } as const)
  }))
  return {
    items,
    rows: projectNativeChatTranscriptMessages(projectStructuredItemsToNativeChat(items))
  }
}

it("keeps a bot's last words before a quiet marker, but not a later silent wakeup's progress", () => {
  const boundary: AgentJournalItemBody = {
    kind: 'message',
    role: 'system',
    blocks: [
      {
        type: 'text',
        text: '',
        providerFrame: {
          ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
          payload: { head: '', byteLength: 0, digest: '', truncated: false }
        }
      }
    ]
  }
  const { rows } = projectTurnItems([
    ['turn', null, { kind: 'turn', turnId: '1', state: 'completed', userItemId: 'turn' }],
    ['progress', 'turn', answer('Checking')],
    ['call-1', 'turn', toolCall('call-1')],
    ['answer', 'turn', answer('Done')],
    ['call-2', 'turn', toolCall('call-2')],
    ['marker', 'turn', answer('NO_REPLY')],
    ['wakeup', 'turn', boundary],
    ['wakeup-progress', 'turn', answer('CI 1')],
    ['call-3', 'turn', toolCall('call-3')],
    ['wakeup-marker', 'turn', answer('NO_REPLY')]
  ])
  const { foldedRows } = nativeChatTurnFold({
    rows: rows.map((message) => nativeChatTurnFoldRow(message, 'turn', undefined, true)),
    settledTurnKeys: new Set(['turn']),
    expandedTurnKeys: new Set()
  })
  const texts = rows
    .filter((_, index) => !foldedRows.has(index))
    .flatMap(({ blocks }) => blocks.flatMap((block) => (block.type === 'text' ? block.text : [])))
  expect(texts.filter((text) => text && text !== 'NO_REPLY')).toEqual(['Done'])
})

it('keeps a tool call on its own turn when the agent starts two turns in a row by itself', () => {
  const bodies: TurnItem[] = [
    ['turn-1', null, { kind: 'turn', turnId: '1', state: 'completed', userItemId: 'turn-1' }],
    ['call-1', 'turn-1', toolCall('call-1')],
    ['answer-1', 'turn-1', answer('First answer')],
    ['turn-2', null, { kind: 'turn', turnId: '2', state: 'completed', userItemId: 'turn-2' }],
    ['call-2', 'turn-2', toolCall('call-2')],
    ['answer-2', 'turn-2', answer('Second answer')]
  ]
  const { rows, items } = projectTurnItems(bodies)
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

describe('a failed call the agent went silent after', () => {
  const call = (id: string, end: Partial<NativeChatToolCallBlock>): NativeChatMessage => ({
    ...work(id),
    blocks: [{ type: 'tool-call', name: 'Bash', input: { command: id }, callId: id, ...end }]
  })
  const passed = (id: string) => call(id, { state: 'completed' })
  const failed = (id: string) => call(id, { state: 'failed' })
  const erredResult: NativeChatMessage = {
    ...work('erred-result'),
    role: 'tool',
    blocks: [{ type: 'tool-result', callId: 'erred', output: 'boom', isError: true }]
  }
  const notice = (id: string, block: Partial<NativeChatTextBlock>): NativeChatMessage => ({
    ...row(id, 'system', id),
    blocks: [{ type: 'text', text: id, tone: 'error', ...block }]
  })
  const words = row('words', 'assistant', 'Waiting for checks to finish.')
  const thought = row('thought', 'reasoning', 'Checking.')
  const later = row('later', 'reasoning', 'Checking again.')

  const interrupted = row('interrupted', 'system', NATIVE_CHAT_INTERRUPTED_STATUS_TEXT)

  it.each<[string, NativeChatMessage[], string[], AgentTurnOutcome?]>([
    ['silent stop', [words, thought, failed('a')], ['words', 'a']],
    [
      'failure told by its result',
      [words, thought, call('erred', {}), erredResult],
      ['words', 'erred']
    ],
    ['thought after it', [words, thought, failed('a'), later], ['words', 'a']],
    ['several calls, last failed', [words, thought, passed('a'), failed('b')], ['words', 'a']],
    ['two failures', [words, thought, failed('a'), later, failed('b')], ['words', 'b']],
    ['recovered in its row', [words, thought, failed('a'), passed('b')], ['words']],
    ['recovered in a later row', [words, thought, failed('a'), later, passed('b')], ['words']],
    ['later reply', [words, thought, failed('a'), row('final', 'assistant', 'Fixed.')], ['final']],
    [
      'Stop pressed',
      [words, thought, call('a', { state: 'failed', endedAs: 'interrupted' })],
      ['words']
    ],
    ['Stop reported as a failure', [words, thought, failed('a')], ['words'], 'cancellation'],
    ['replaced turn', [words, thought, failed('a')], ['words'], 'superseded'],
    ['interrupted status row', [words, thought, failed('a'), interrupted], ['words']],
    ['no prose', [thought, failed('a')], []],
    [
      'Orca stop row',
      [words, thought, failed('a'), notice('stop', { presentation: 'orca-stop' })],
      ['words', 'a', 'stop']
    ],
    ['provider error row', [words, thought, failed('a'), notice('error', {})], ['words', 'error']]
  ])('%s', (_name, turn, visible, verdict) => {
    const rows = projectNativeChatTranscriptMessages(
      [row('opener', 'user', 'Check.'), ...turn].map((message, timestamp) => ({
        ...message,
        timestamp
      }))
    )
    const { foldedRows } = nativeChatTurnFold({
      rows: rows.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
      settledTurnKeys: new Set(['opener']),
      stoppedTurnKeys: new Set(
        nativeChatStoppedTurnKeys({
          opener: { startedAt: 1, thinking: false, workedSeconds: 1, verdict }
        })
      ),
      expandedTurnKeys: new Set()
    })
    expect(rows.filter((_, index) => !foldedRows.has(index)).map(({ id }) => id)).toEqual([
      'opener',
      ...visible
    ])
  })
})
