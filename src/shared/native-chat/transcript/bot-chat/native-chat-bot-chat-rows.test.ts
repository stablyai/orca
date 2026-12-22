import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import type { BotAutomationFacts } from '../../../bots/bot-automation-rows'
import type { AutomationRunMessage } from '../../../automations/automation-run-message'
import { webhookRuleId } from '../../../connector-webhook-contract'
import { nativeChatBotChatRowKind } from './native-chat-bot-chat-rows'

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
              presentation: 'bot-request',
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
              presentation: 'sent-session-request',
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
              presentation: 'bot-import-done',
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
              presentation: 'bot-request',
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
              presentation: 'bot-request',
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
              presentation: 'connector-offer',
              connectorOffer: { botId: 'b1', source: 'slack' }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('kept')
})

it('folds botContext and tidyUp notices as updates', () => {
  expect(
    nativeChatBotChatRowKind(
      row(
        {
          blocks: [
            {
              type: 'text',
              text: 'Updated soul applied · Memory edited outside this chat',
              presentation: 'bot-context',
              botContext: { botId: 'b1', changed: ['soul', 'memory'] }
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
              text: 'Tidied memory · 2 changes',
              presentation: 'bot-tidy-up',
              tidyUp: { botId: 'b1', changes: 2 }
            }
          ]
        },
        'system'
      )
    )
  ).toBe('update')
})

it("folds the agent's own status moves as updates, hides owner/comment bookkeeping, and draws asks as Needs you", () => {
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
  const ownerMove = row(
    {
      botItemNote: {
        noteId: 'n-owner-move',
        by: 'owner',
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
  const botComment = row(
    {
      botItemNote: {
        noteId: 'n-bot-comment',
        by: 'bot',
        entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Working on it' }]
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
  expect(nativeChatBotChatRowKind(moved)).toBe('update')
  expect(nativeChatBotChatRowKind(ownerMove)).toBe('hidden')
  expect(nativeChatBotChatRowKind(ownerComment)).toBe('hidden')
  expect(nativeChatBotChatRowKind(botComment)).toBe('hidden')
  expect(nativeChatBotChatRowKind(asked)).toBe('ask')
})

it('keeps a saved webhook automation, whose setup card has the Copy URL, out of the fold', () => {
  const hooked: BotAutomationFacts = {
    ...AUTOMATION,
    on: [{ id: webhookRuleId('wh_CreatedCreatedCr'), source: 'webhook', event: 'call' }]
  }
  const saved = (change: 'created' | 'updated', automation: BotAutomationFacts) =>
    nativeChatBotChatRowKind(row({ automationSaved: { change, automation } }, 'system'))
  expect(saved('created', hooked)).toBe('kept')
  expect(saved('updated', hooked)).toBe('kept')
  expect(saved('updated', { ...hooked, enabled: false })).toBe('kept')
  // A wait draws as its wait row, which has no card, even when a hook can end it.
  expect(saved('created', { ...hooked, once: {} })).toBe('update')
  expect(saved('updated', AUTOMATION)).toBe('update')
})
