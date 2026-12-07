import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import type { BotAutomationFacts } from '../../../bots/bot-automation-rows'
import type { AutomationRunMessage } from '../../../automations/automation-run-message'
import {
  NATIVE_CHAT_BOT_CARD_ROW_KIND,
  nativeChatBotChatRowKind
} from './native-chat-bot-chat-rows'
import type { NativeChatBotCardKind } from '../../bot-cards/native-chat-bot-card-kind'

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

it('folds mail, worker starts, automation runs and terse cards as updates', () => {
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
              text: 'Handed to Review',
              botRequest: {
                toBotId: 'b1',
                toBotName: 'Review',
                purpose: 'handoff',
                subject: 'PR 892: review fixes',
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
                name: 'Relay',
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

it("keeps waiting mail, refused or unsent requests, failures, action cards and runs that couldn't start on their own rows", () => {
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
              text: 'Not sent to Review',
              botRequest: {
                toBotId: 'b1',
                toBotName: 'Review',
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
              text: 'Not sent to Review',
              botRequest: {
                toBotId: 'b1',
                toBotName: 'Review',
                purpose: 'handoff',
                subject: 'Check it'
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
  expect(
    nativeChatBotChatRowKind(
      row(
        {
          blocks: [
            {
              type: 'text',
              text: 'Connect Slack',
              connectorOffer: { botId: 'b1', source: 'slack' }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('kept')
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
