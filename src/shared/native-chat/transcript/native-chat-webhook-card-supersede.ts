// One hook has one URL, so of its webhook setup rows only the newest stays a card.

import type { NativeChatMessage } from '../native-chat-types'
import { automationHookId } from '../../automation-event-triggers'
import { nativeChatSavedAutomationDrawsWebhookCard } from './bot-chat/native-chat-bot-chat-rows'

/** Webhook setup rows that a later row for the same hook replaces. */
export function supersededWebhookRows(
  messages: readonly NativeChatMessage[]
): Set<NativeChatMessage> {
  const newest = new Map<string, NativeChatMessage>()
  const superseded = new Set<NativeChatMessage>()
  for (const message of messages) {
    const saved = message.automationSaved
    if (!saved || !nativeChatSavedAutomationDrawsWebhookCard(saved)) {
      continue
    }
    const hookId = automationHookId(saved.automation)!
    const earlier = newest.get(hookId)
    if (earlier) {
      superseded.add(earlier)
    }
    newest.set(hookId, message)
  }
  return superseded
}

// One marked row per source row, so a re-projection keeps its identity and its rendered row.
const supersededRows = new WeakMap<NativeChatMessage, NativeChatMessage>()

export function supersededWebhookRow(message: NativeChatMessage): NativeChatMessage {
  let marked = supersededRows.get(message)
  if (!marked) {
    marked = {
      ...message,
      automationSaved: { ...message.automationSaved!, webhookSuperseded: true }
    }
    supersededRows.set(message, marked)
  }
  return marked
}
