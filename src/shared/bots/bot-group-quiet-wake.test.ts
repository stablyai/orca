import { expect, it } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalTurnItem
} from '../agent-session/journal/agent-session-journal-types'
import type { BotGroupTurn } from './bot-group-schema'
import { isQuietBotGroupWake } from './bot-group-quiet-wake'

const wake: BotGroupTurn = {
  operationId: 'item-wake',
  botId: 'release-bot',
  botName: 'Release bot',
  avatar: null,
  agent: 'claude',
  sessionId: 'bot-group-member-release',
  mailbox: true
}

function item(sequence: number, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return {
    itemId: `item-${sequence}`,
    sequence,
    revision: 1,
    observedAt: sequence,
    turnScope: { kind: 'turn', turnItemId: 'item-1' },
    body
  }
}

const success: AgentJournalTurnItem = {
  kind: 'turn',
  turnId: 'provider-turn',
  state: 'completed',
  outcome: 'success',
  userItemId: 'item-2'
}
const prompt = item(2, {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'An item changed.' }]
})
const thought = item(3, {
  kind: 'message',
  role: 'reasoning',
  state: 'completed',
  blocks: [{ type: 'text', text: 'Check whether the release notes need an update.' }]
})
const read = item(5, {
  kind: 'tool-call',
  name: 'Read',
  state: 'completed',
  input: { file_path: 'RELEASE.md' }
})
const silent = [item(1, success), prompt, thought, read]
const answer = (text: string) =>
  item(6, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] })
const quiet = [...silent, answer('**NO_REPLY**')]

it('hides a successful silent wake with completed text-only reasoning and a read', () => {
  expect(isQuietBotGroupWake(wake, silent)).toBe(true)
  const legacyThought = item(3, {
    kind: 'message',
    role: 'reasoning',
    blocks: [{ type: 'text', text: 'Check whether the release notes need an update.' }]
  })
  expect(isQuietBotGroupWake(wake, [item(1, success), prompt, legacyThought, read])).toBe(true)
})

it('hides a quiet marker, including when an older host saved it as a detached reply', () => {
  expect(isQuietBotGroupWake(wake, quiet)).toBe(true)
  expect(isQuietBotGroupWake({ ...wake, reply: '**NO_REPLY**' }, quiet)).toBe(true)
})

it.each<[string, Partial<BotGroupTurn>]>([
  ['answer', { answer: 'The notes are current.' }],
  ['error', { error: 'Delivery failed.' }],
  ['revoked membership', { revoked: true }],
  ['handoff', { handedOff: ['review-bot'] }],
  ['sent mail', { mailed: ['review-bot'] }]
])('keeps an otherwise quiet wake visible with %s', (_label, facts) => {
  expect(isQuietBotGroupWake({ ...wake, ...facts }, quiet)).toBe(false)
})

it('keeps a saved reply visible even when its prose came before a read', () => {
  const text = 'The release notes are current.'
  const narration = item(4, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text }]
  })
  const journal = [item(1, success), prompt, thought, narration, read]
  const saved = { ...wake, reply: text }

  expect(isQuietBotGroupWake(saved, journal)).toBe(false)
})

it.each<[string, AgentJournalTurnItem]>([
  ['steered turn', { ...success, steered: true }],
  ['failed outcome', { ...success, outcome: 'failure' }],
  ['interrupted turn', { ...success, state: 'interrupted', outcome: undefined }],
  ['running turn', { ...success, state: 'running' }],
  ['unknown outcome', { ...success, outcome: undefined }]
])('keeps an otherwise quiet %s visible', (_label, lifecycle) => {
  expect(isQuietBotGroupWake(wake, [item(1, lifecycle), prompt])).toBe(false)
})

it.each<[string, AgentJournalRenderItem]>([
  ['final prose', answer('The release notes are current.')],
  [
    'recorded question',
    item(6, {
      kind: 'question',
      question: 'Publish the release notes?',
      options: [{ id: 'publish', label: 'Publish' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    })
  ],
  [
    'tool-only question',
    item(6, {
      kind: 'tool-call',
      name: 'AskUserQuestion',
      state: 'completed',
      input: {
        questions: [
          {
            question: 'Publish the release notes?',
            header: 'Release',
            options: [
              { label: 'Publish', description: 'Publish the notes now' },
              { label: 'Wait', description: 'Leave the notes as they are' }
            ],
            multiSelect: false
          }
        ]
      }
    })
  ],
  [
    'write tool',
    item(6, {
      kind: 'tool-call',
      name: 'Write',
      state: 'completed',
      input: { file_path: 'RELEASE.md', content: 'Release notes' }
    })
  ],
  [
    'failed read',
    item(6, {
      kind: 'tool-call',
      name: 'Read',
      state: 'failed',
      input: { file_path: 'RELEASE.md' }
    })
  ],
  ['visual directive', answer('::orca-visual{file="chart.html" title="Release summary"}')],
  ['shortened answer', { ...answer('NO_REPLY'), shortened: true }],
  [
    'running reasoning',
    item(6, {
      kind: 'message',
      role: 'reasoning',
      state: 'running',
      blocks: [{ type: 'text', text: 'Still thinking.' }]
    })
  ],
  ['unscoped answer', { ...answer('Older journal text.'), turnScope: undefined }],
  [
    'answer scoped to another turn',
    {
      ...answer('Another turn’s text.'),
      turnScope: { kind: 'turn', turnItemId: 'another-turn' }
    }
  ]
])('keeps a wake visible when it has %s', (_label, row) => {
  expect(isQuietBotGroupWake(wake, [...silent, row])).toBe(false)
})
