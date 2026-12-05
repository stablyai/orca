import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import type { BotAutomationFacts } from '../../../bots/bot-automation-rows'
import type { AutomationRunMessage } from '../../../automations/automation-run-message'
import type { NativeChatBotCardKind } from '../../bot-cards/native-chat-bot-card-kind'
import {
  NATIVE_CHAT_BOT_CARD_ROW_KIND,
  nativeChatBotChatRowKind
} from './native-chat-bot-chat-rows'

const row = (
  extra: Partial<NativeChatMessage>,
  role: NativeChatMessage['role'] = 'user'
): NativeChatMessage => ({
  id: 'r',
  role,
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: 'words' }],
  ...extra
})

const ITEM = { uid: 'u', number: 1, title: 'Export default' }
const FROM = { kind: 'agent', senders: [], orchestration: null } as const
const AUTOMATION: BotAutomationFacts = {
  id: 'a',
  name: 'Nightly',
  enabled: true,
  nextRunAt: 0,
  updatedAt: 0,
  dtstart: 0,
  rrule: 'FREQ=DAILY',
  workspaceId: null
}
const RUN: AutomationRunMessage = {
  runId: 'r',
  automation: AUTOMATION,
  trigger: 'scheduled',
  instructionsLength: 0
}

it("keeps the owner's words and the bot's answers", () => {
  expect(nativeChatBotChatRowKind(row({}))).toBe('kept')
  expect(nativeChatBotChatRowKind(row({}, 'assistant'))).toBe('kept')
})

it('folds mail, worker starts, automation runs and reporting cards as updates', () => {
  expect(nativeChatBotChatRowKind(row({ from: FROM }))).toBe('update')
  expect(nativeChatBotChatRowKind(row({ agentStart: true, from: FROM }))).toBe('update')
  expect(nativeChatBotChatRowKind(row({ automationRun: RUN }))).toBe('update')
  expect(
    nativeChatBotChatRowKind(
      row({ automationSaved: { change: 'created', automation: AUTOMATION } }, 'system')
    )
  ).toBe('update')
  expect(
    nativeChatBotChatRowKind(
      row(
        {
          blocks: [
            {
              type: 'text',
              text: 'Handed to Pip: Check it',
              botRequest: {
                toBotId: 'b1',
                toBotName: 'Pip',
                purpose: 'handoff',
                subject: 'Check it',
                messageId: 'msg-1'
              }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('update')
  expect(
    nativeChatBotChatRowKind(
      row(
        {
          blocks: [
            {
              type: 'text',
              text: 'Handed to Review: Check it',
              sentSessionRequest: {
                purpose: 'handoff',
                recipient: 'Review',
                subject: 'Check it'
              }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('update')
  expect(
    nativeChatBotChatRowKind(
      row(
        {
          blocks: [
            {
              type: 'text',
              text: 'Imported',
              botImportDone: {
                app: 'OpenClaw',
                name: 'Pip',
                botId: 'b1',
                created: [],
                stayed: [],
                paused: 0
              }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('update')
})

it("keeps waiting mail, failures, refused requests and runs that couldn't start on their own rows", () => {
  expect(nativeChatBotChatRowKind(row({ from: FROM, queued: true }))).toBe('kept')
  const notStarted = { run: RUN, actsFor: [], error: 'Offline', text: 'Run it', at: 1 }
  expect(nativeChatBotChatRowKind(row({ automationRunNotStarted: notStarted }, 'system'))).toBe(
    'kept'
  )
  expect(
    nativeChatBotChatRowKind(
      row(
        {
          blocks: [
            {
              type: 'text',
              text: 'Not sent to Pip',
              botRequest: {
                toBotId: 'b1',
                toBotName: 'Pip',
                purpose: 'question',
                subject: 'Check it',
                refusal: 'bot_paused'
              }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('kept')
  expect(
    nativeChatBotChatRowKind(
      row(
        {
          blocks: [
            {
              type: 'text',
              text: 'Failed',
              tone: 'error',
              failure: { kind: 'startFailed' }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('kept')
})

it('folds bot item updates and questions, keeps owner item comments and answers, and hides empty notes', () => {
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
  const ownerAnswer = row(
    {
      botItemNote: {
        noteId: 'n',
        by: 'owner',
        entries: [
          { ...ITEM, status: 'working', event: 'commented', text: 'CSV', answers: 'e1' },
          { ...ITEM, status: 'working', event: 'status', from: 'needs_you', to: 'working' }
        ]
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
          {
            ...ITEM,
            status: 'working',
            event: 'commented',
            text: 'CSV or JSON?',
            question: { id: 'e1', text: 'CSV or JSON?' }
          },
          { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
        ]
      }
    },
    'system'
  )
  const legacyAsked = row(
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
  const empty = row(
    {
      botItemNote: { noteId: 'empty', by: 'bot', entries: [] }
    },
    'system'
  )
  expect(nativeChatBotChatRowKind(moved)).toBe('update')
  expect(nativeChatBotChatRowKind(ownerComment)).toBe('kept')
  expect(nativeChatBotChatRowKind(ownerAnswer)).toBe('kept')
  expect(nativeChatBotChatRowKind(asked)).toBe('update')
  expect(nativeChatBotChatRowKind(legacyAsked)).toBe('update')
  expect(nativeChatBotChatRowKind(empty)).toBe('hidden')
})

it('classifies every NativeChatBotCardKind explicitly as update or kept', () => {
  const allKinds: Record<NativeChatBotCardKind, 'update' | 'kept'> = {
    memoryUpdated: 'update',
    toolAdded: 'update',
    importDone: 'update',
    botRequest: 'update',
    sentSessionRequest: 'update',
    connectorOffer: 'kept',
    importPlan: 'kept',
    googleSetup: 'kept',
    composioSetup: 'kept',
    createOffer: 'kept',
    webhook: 'kept'
  }
  expect(Object.keys(NATIVE_CHAT_BOT_CARD_ROW_KIND).sort()).toEqual(Object.keys(allKinds).sort())
  expect(NATIVE_CHAT_BOT_CARD_ROW_KIND).toEqual(allKinds)
})
