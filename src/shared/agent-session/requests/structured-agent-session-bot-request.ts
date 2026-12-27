import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { normalizePromptField } from '../../agent-status/contracts/agent-status-field-normalization'
import { latestStructuredAgentSessionPrompt } from './structured-agent-session-latest-request'
import { isStructuredAgentSessionCommandEntry } from './structured-agent-session-command-entry'

/** Who sent a bot chat's newest request: a person (named when a connector says who), or an
 *  automation by its name. Null: the chat holds only Orca's own messages. */
export type StructuredAgentSessionBotRequest =
  | { from: 'person'; text: string; name?: string }
  | { from: 'automation'; name: string }

// Messages Orca writes itself: a new bot's kickoff, a setup card's click, a hand-over, a restart's resume.
const ORCA_ORIGINS: ReadonlySet<string> = new Set([
  'bot-created',
  'card-answer',
  'took-over',
  'home-rotation',
  'restart-continuation'
])

/** The newest request a person or an automation sent, reading user messages newest first. */
export function structuredAgentSessionBotRequest(
  usersNewestFirst: Iterable<AgentJournalRenderItem>
): StructuredAgentSessionBotRequest | null {
  for (const item of usersNewestFirst) {
    const { body } = item
    if (
      body.kind !== 'message' ||
      body.role !== 'user' ||
      !isRootAgentJournalItem(item) ||
      isStructuredAgentSessionCommandEntry(body) ||
      // Another agent's mail, not a request to this bot.
      body.from !== undefined ||
      (body.origin !== undefined && ORCA_ORIGINS.has(body.origin))
    ) {
      continue
    }
    if (body.origin === 'automation-run') {
      const name = body.automationRun?.automation.name.trim()
      if (name) {
        return { from: 'automation', name }
      }
      continue
    }
    const text = normalizePromptField(latestStructuredAgentSessionPrompt([item]))
    if (!text) {
      continue
    }
    const name = body.origin === 'connector' ? body.asker?.name?.trim() : undefined
    return { from: 'person', text, ...(name ? { name } : {}) }
  }
  return null
}

/** The same over a chat's rows in journal order. */
export function structuredAgentSessionBotRequestOf(
  items: readonly AgentJournalRenderItem[]
): StructuredAgentSessionBotRequest | null {
  return structuredAgentSessionBotRequest(newestFirst(items))
}

function* newestFirst(items: readonly AgentJournalRenderItem[]): Iterable<AgentJournalRenderItem> {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    yield items[index]!
  }
}
