import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_REPLY_BOUNDARY_FRAME } from '../../../agent-session/journal/agent-session-reply-boundary'
import { projectStructuredItemsToNativeChat } from '../../../agent-session/view/structured-agent-session-projection'
import {
  NATIVE_CHAT_INTERRUPTED_STATUS_TEXT,
  isToolResultBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatMessage,
  type NativeChatTextBlock,
  type NativeChatToolCallBlock
} from '../../native-chat-types'
import { backgroundTaskJournalBody } from '../../input/task-lists/native-chat-background-task-row'
import { foldToolMessages } from '../../tools/native-chat-tool-fold'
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

it('folds the first progress after an option picked on a question card, but keeps the reply to any other message', () => {
  const visible = (reply: string, options: readonly string[] = ['Upgrades', 'APIs']) => {
    const messages: NativeChatMessage[] = [
      row('opener', 'user', 'Review the changes.'),
      {
        ...row('question', 'assistant', 'Which area\nfirst?'),
        blocks: [
          { type: 'text', text: 'Which area\nfirst?' },
          {
            type: 'tool-call',
            name: 'request_user_input_async',
            input: { questions: [{ title: 'Which area\nfirst?', options }] }
          }
        ]
      },
      row('progress-before', 'assistant', 'I will inspect the files.'),
      work('work-before'),
      row('reply', 'user', reply),
      row('progress-after', 'assistant', 'I will compare the APIs.'),
      work('work-after'),
      row('final', 'assistant', 'The upgrade steps are ready.')
    ]
    const { foldedRows } = nativeChatTurnFold({
      rows: messages.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
      settledTurnKeys: new Set(['opener']),
      expandedTurnKeys: new Set()
    })
    return messages.filter((_, index) => !foldedRows.has(index)).map(({ id }) => id)
  }
  expect(visible('> Which area first?\n\nUpgrades')).toEqual([
    'opener',
    'question',
    'progress-before',
    'reply',
    'final'
  ])
  // The card offers "Upgrades "; the send stores "Upgrades" with its line end trimmed.
  expect(visible('> Which area first?\n\nUpgrades', ['Upgrades ', 'APIs'])).toEqual([
    'opener',
    'question',
    'progress-before',
    'reply',
    'final'
  ])
  expect(visible('> Which area first?\n\nWhat is the difference?')).toEqual([
    'opener',
    'question',
    'progress-before',
    'reply',
    'progress-after',
    'final'
  ])
  expect(visible('> I will inspect the files.\n\nWhy?')).toEqual([
    'opener',
    'question',
    'progress-before',
    'reply',
    'progress-after',
    'final'
  ])
})

it('folds the work around a multi-question pick whose last label lost its trailing space on send', () => {
  const messages: NativeChatMessage[] = [
    row('opener', 'user', 'Review the changes.'),
    {
      ...row('question', 'assistant', 'Which area first? Add tests?'),
      blocks: [
        { type: 'text', text: 'Which area first? Add tests?' },
        {
          type: 'tool-call',
          name: 'request_user_input_async',
          input: {
            questions: [
              { title: 'Which area first?', options: ['Upgrades ', 'APIs'] },
              { title: 'Add tests?', options: ['Yes ', 'No'] }
            ]
          }
        }
      ]
    },
    row('progress-before', 'assistant', 'I will inspect the files.'),
    work('work-before'),
    // The card keeps the picked label's trailing space inside the message; the send drops only the last one.
    row('reply', 'user', '> Which area first?\n\nUpgrades \n\n> Add tests?\n\nYes'),
    row('progress-after', 'assistant', 'I will compare the APIs.'),
    work('work-after'),
    row('final', 'assistant', 'The upgrade steps are ready.')
  ]
  const { foldedRows } = nativeChatTurnFold({
    rows: messages.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
    settledTurnKeys: new Set(['opener']),
    expandedTurnKeys: new Set()
  })
  expect(messages.filter((_, index) => !foldedRows.has(index)).map(({ id }) => id)).toEqual([
    'opener',
    'question',
    'progress-before',
    'reply',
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

describe('background commands in a settled turn', () => {
  function taskRow(
    id: string,
    block: Partial<NativeChatBackgroundTaskBlock>,
    timestamp = 10
  ): NativeChatMessage {
    const task: NativeChatBackgroundTaskBlock = {
      type: 'background-task',
      taskId: id,
      kind: 'command',
      label: 'pnpm lint',
      state: 'done',
      ...block
    }
    return {
      id,
      role: 'system',
      blocks: backgroundTaskJournalBody(task).blocks,
      timestamp,
      source: 'transcript'
    }
  }

  it.each<[string, NativeChatMessage[], string[]]>([
    [
      'done',
      [
        taskRow('cmd', { state: 'done', settledAt: 20 }),
        { ...row('reply', 'assistant', 'Done.'), timestamp: 30 }
      ],
      ['reply']
    ],
    [
      'stopped',
      [
        taskRow('cmd', { state: 'idle', settledAt: 20 }),
        { ...row('reply', 'assistant', 'Stopped.'), timestamp: 30 }
      ],
      ['reply']
    ],
    [
      'answered failure',
      [
        taskRow('cmd', { state: 'blocked', settledAt: 20, error: 'exit 1' }),
        { ...row('reply', 'assistant', 'It failed.'), timestamp: 30 }
      ],
      ['reply']
    ],
    [
      'answered failure before a reply with an older timestamp',
      [
        taskRow('cmd', { state: 'blocked', settledAt: 20 }),
        { ...row('reply', 'assistant', 'It failed.'), timestamp: 30 },
        { ...row('older', 'assistant', 'Retrying.'), timestamp: 15 }
      ],
      ['reply', 'older']
    ],
    [
      'late failure',
      [
        taskRow('cmd', { state: 'blocked', settledAt: 40, error: 'exit 1' }),
        { ...row('reply', 'assistant', 'Started it.'), timestamp: 30 }
      ],
      ['cmd', 'reply']
    ],
    [
      'unanswered failure after words',
      [
        { ...row('reply', 'assistant', 'Started it.'), timestamp: 20 },
        taskRow('cmd', { state: 'blocked', settledAt: 20, error: 'exit 1' }, 20)
      ],
      ['reply', 'cmd']
    ],
    [
      'running',
      [
        taskRow('cmd', { state: 'working' }),
        { ...row('reply', 'assistant', 'Running.'), timestamp: 30 }
      ],
      ['cmd', 'reply']
    ],
    [
      'lost',
      [
        taskRow('cmd', { state: 'unverifiable', settledAt: 20 }),
        { ...row('reply', 'assistant', 'Lost contact.'), timestamp: 30 }
      ],
      ['cmd', 'reply']
    ],
    [
      'workflow stays outside',
      [
        taskRow('wf', { kind: 'workflow', state: 'done', settledAt: 20 }),
        { ...row('reply', 'assistant', 'Done.'), timestamp: 30 }
      ],
      ['wf', 'reply']
    ]
  ])('%s', (_name, turn, visible) => {
    const rows = [row('opener', 'user', 'Run lint.'), ...turn]
    const { foldedRows } = nativeChatTurnFold({
      rows: rows.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined)),
      settledTurnKeys: new Set(['opener']),
      expandedTurnKeys: new Set()
    })
    expect(rows.filter((_, index) => !foldedRows.has(index)).map(({ id }) => id)).toEqual([
      'opener',
      ...visible
    ])
  })

  it('merges a finished own-call command into its step and keeps other task ids separate', () => {
    const call = (id: string): NativeChatMessage => ({
      id: `call-${id}`,
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: 'Bash',
          input: { command: 'pnpm lint' },
          callId: id,
          state: 'completed'
        }
      ],
      timestamp: 5,
      source: 'transcript'
    })
    const sameId = projectNativeChatTranscriptMessages([
      row('opener', 'user', 'Run lint.'),
      call('call-1'),
      taskRow('task-1', {
        taskId: 'call-1',
        parentToolUseId: 'call-1',
        state: 'done',
        summary: 'All clear'
      })
    ])
    expect(sameId.map(({ id }) => id)).toEqual(['opener', 'call-call-1'])
    const mergedResult = sameId[1]?.blocks.find(isToolResultBlock)
    expect(mergedResult).toEqual({ type: 'tool-result', callId: 'call-1', output: 'All clear' })

    const otherId = projectNativeChatTranscriptMessages([
      row('opener', 'user', 'Run lint.'),
      call('call-1'),
      taskRow('task-2', {
        taskId: 'bg-99',
        parentToolUseId: 'call-1',
        state: 'done',
        summary: 'Separate output'
      })
    ])
    expect(otherId.map(({ id }) => id)).toEqual(['opener', 'call-call-1', 'task-2'])
    expect(otherId[1]?.blocks.some(isToolResultBlock)).toBe(false)
  })

  it('keeps task output after a positional result and emits a later orphan once', () => {
    const call: NativeChatMessage = {
      ...row('call', 'assistant', ''),
      blocks: [{ type: 'tool-call', name: 'Bash', input: {}, callId: 'cmd' }]
    }
    const task = taskRow('cmd', { parentToolUseId: 'cmd', summary: 'All clear' })
    const result: NativeChatMessage = {
      ...row('result', 'tool', ''),
      blocks: [{ type: 'tool-result', output: 'Started' }]
    }
    expect.soft(foldToolMessages([call, result, task]).map(({ id }) => id)).toEqual(['call', 'cmd'])
    const late: NativeChatMessage = {
      ...result,
      blocks: [{ type: 'tool-result', callId: 'cmd', output: 'Late' }]
    }
    expect(foldToolMessages([call, task, late]).map(({ id }) => id)).toEqual(['call', 'result'])
  })

  it('gives a folded tool row the last tool end time, not the assistant row own end', () => {
    const reply: NativeChatMessage = {
      ...row('reply', 'assistant', 'Checking'),
      completedAt: 1_000,
      blocks: [
        { type: 'text', text: 'Checking' },
        { type: 'tool-call', name: 'Bash', input: {}, callId: 'tool-1' },
        { type: 'tool-call', name: 'Bash', input: {}, callId: 'tool-2' }
      ]
    }
    const result = (callId: string, completedAt: number): NativeChatMessage => ({
      ...row(callId, 'tool', ''),
      completedAt,
      blocks: [{ type: 'tool-result', callId, output: callId }]
    })
    const folded = foldToolMessages([reply, result('tool-1', 4_500), result('tool-2', 9_000)])
    expect(folded).toHaveLength(1)
    expect(folded[0]?.id).toBe('reply')
    expect(folded[0]?.completedAt).toBe(9_000)
    // Overlapping tools can finish out of row order; the latest end still anchors the pause.
    const overlapping = foldToolMessages([reply, result('tool-2', 9_000), result('tool-1', 4_500)])
    expect(overlapping[0]?.completedAt).toBe(9_000)
    // An older host sends no tool end; the reply's own end would count the tool's run as thinking.
    const unknown = foldToolMessages([reply, { ...result('tool-1', 0), completedAt: undefined }])
    expect(unknown[0]?.completedAt).toBeUndefined()
  })

  it('does not let an ended command break a bot reply kept before a quiet marker', () => {
    const boundary: NativeChatMessage = {
      id: 'wakeup',
      role: 'system',
      timestamp: 15,
      source: 'transcript',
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
    const rows: NativeChatMessage[] = [
      row('opener', 'user', 'Watch CI.'),
      { ...row('first', 'assistant', 'Waiting on checks.'), timestamp: 10 },
      boundary,
      {
        id: 'report',
        role: 'assistant',
        timestamp: 20,
        source: 'transcript',
        blocks: [
          { type: 'text', text: 'Checks passed.' },
          { type: 'tool-call', name: 'TaskStop', input: {}, state: 'completed' }
        ]
      },
      taskRow('stopped', { state: 'idle', settledAt: 20 }, 21),
      { ...row('marker', 'assistant', 'NO_REPLY'), timestamp: 22 }
    ]
    const { foldedRows } = nativeChatTurnFold({
      rows: rows.map((message) => nativeChatTurnFoldRow(message, 'opener', undefined, true)),
      settledTurnKeys: new Set(['opener']),
      expandedTurnKeys: new Set()
    })
    expect(rows.filter((_, index) => !foldedRows.has(index)).map(({ id }) => id)).toContain(
      'report'
    )
  })
})
