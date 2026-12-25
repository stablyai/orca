import { expect, it } from 'vitest'
import { webhookRuleId } from '../../connector-webhook-contract'
import type { NativeChatMessage } from '../native-chat-types'
import {
  nativeChatBotChatRowKind,
  nativeChatSavedAutomationDrawsWebhookCard
} from './bot-chat/native-chat-bot-chat-rows'
import { nativeChatMessageDrawsOneLineRow } from './events/native-chat-activity-rows'
import { foldAutomationRunCards } from './native-chat-transcript-projection'

const saved = (id: string, hookId: string | null): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: 1,
  blocks: [],
  automationSaved: {
    change: 'updated',
    automation: {
      id,
      name: id,
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      workspaceId: null,
      on: hookId ? [{ id: webhookRuleId(hookId), source: 'webhook', event: 'call' }] : []
    }
  }
})
const words = (id: string, role: 'user' | 'assistant'): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: id }]
})

const HOOK = 'wh_CreatedCreatedCr'
const OTHER = 'wh_OtherOtherOtherO'

const cards = (rows: NativeChatMessage[]): string[] =>
  rows
    .filter((row) => nativeChatSavedAutomationDrawsWebhookCard(row.automationSaved))
    .map((row) => row.id)

it('keeps only the newest card of one hook, with words and replies in between', () => {
  const rows = foldAutomationRunCards([
    saved('created', HOOK),
    words('ask', 'user'),
    saved('edit1', HOOK),
    words('reply', 'assistant'),
    saved('edit2', HOOK)
  ])
  expect(rows.map((row) => row.id)).toEqual(['created', 'ask', 'edit1', 'reply', 'edit2'])
  expect(cards(rows)).toEqual(['edit2'])
  // The replaced rows follow the plain saved row's rules: they fold and draw as one line.
  for (const row of [rows[0]!, rows[2]!]) {
    expect(nativeChatBotChatRowKind(row)).toBe('update')
    expect(nativeChatMessageDrawsOneLineRow(row)).toBe(true)
  }
  expect(nativeChatBotChatRowKind(rows[4]!)).toBe('kept')
  expect(nativeChatMessageDrawsOneLineRow(rows[4]!)).toBe(false)
})

it('leaves other hooks and rows with no hook alone', () => {
  const rows = [saved('a', HOOK), saved('plain', null), saved('b', OTHER)]
  expect(foldAutomationRunCards(rows)).toBe(rows)
  const mixed = foldAutomationRunCards([...rows, saved('a2', HOOK)])
  expect(cards(mixed)).toEqual(['b', 'a2'])
  expect(mixed[1]).toBe(rows[1])
  expect(mixed[2]).toBe(rows[2])
})

it('keeps a replaced row the same object across projections and leaves the source untouched', () => {
  const rows = [saved('created', HOOK), saved('edit', HOOK)]
  const first = foldAutomationRunCards(rows)
  expect(foldAutomationRunCards(rows)[0]).toBe(first[0])
  expect(cards(rows)).toEqual(['created', 'edit'])
})

it('does not let a wait on the same hook take the card away', () => {
  const wait = saved('wait', HOOK)
  wait.automationSaved!.automation.once = {}
  expect(cards(foldAutomationRunCards([saved('created', HOOK), wait]))).toEqual(['created'])
})
