import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatBotChatRowKind } from './native-chat-bot-chat-rows'

const row = (extra: Partial<NativeChatMessage>, role: NativeChatMessage['role'] = 'user') =>
  ({
    id: 'r',
    role,
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text: 'words' }],
    ...extra
  }) as NativeChatMessage

const ITEM = { uid: 'u', number: 1, title: 'Export default' }
const FROM = { kind: 'agent', senders: [], orchestration: null } as const
const AUTOMATION = { id: 'a', name: 'Nightly' } as never

it("keeps the owner's words and the bot's answers", () => {
  expect(nativeChatBotChatRowKind(row({}))).toBe('kept')
  expect(nativeChatBotChatRowKind(row({}, 'assistant'))).toBe('kept')
})

it('folds mail, worker starts, automation runs and terse cards as updates', () => {
  expect(nativeChatBotChatRowKind(row({ from: FROM }))).toBe('update')
  expect(nativeChatBotChatRowKind(row({ agentStart: true, from: FROM }))).toBe('update')
  expect(
    nativeChatBotChatRowKind(
      row({ automationRun: { runId: 'r', automation: AUTOMATION } as never })
    )
  ).toBe('update')
  expect(
    nativeChatBotChatRowKind(
      row({ automationSaved: { change: 'created', automation: AUTOMATION } }, 'system')
    )
  ).toBe('update')
})

it("keeps waiting mail and a run that couldn't start on their own rows", () => {
  expect(nativeChatBotChatRowKind(row({ from: FROM, queued: true }))).toBe('kept')
  expect(nativeChatBotChatRowKind(row({ automationRunNotStarted: {} as never }, 'system'))).toBe(
    'kept'
  )
})

it('leaves item bookkeeping out, and draws an ask as Needs you', () => {
  const moved = row(
    {
      botItemNote: {
        noteId: 'n',
        by: 'bot',
        entries: [{ ...ITEM, status: 'done', event: 'status', from: 'working', to: 'done' }]
      }
    },
    'system'
  )
  const ownerComment = row(
    {
      botItemNote: {
        noteId: 'n',
        by: 'owner',
        entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Looks good' }]
      }
    },
    'system'
  )
  const asked = row(
    {
      botItemNote: {
        noteId: 'n',
        by: 'bot',
        entries: [
          { ...ITEM, status: 'working', event: 'commented', text: 'CSV or JSON?' },
          { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
        ]
      }
    },
    'system'
  )
  expect(nativeChatBotChatRowKind(moved)).toBe('hidden')
  expect(nativeChatBotChatRowKind(ownerComment)).toBe('hidden')
  expect(nativeChatBotChatRowKind(asked)).toBe('ask')
})
