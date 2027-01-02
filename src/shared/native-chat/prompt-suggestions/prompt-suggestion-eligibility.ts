import type { AgentJournalMessageItem } from '../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../../agent-session/journal/agent-journal-turn-lifecycle'

const NATIVE_PROMPT_SUGGESTION_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'codex'])

/** Sidecar suggestions only serve providers without native prediction support. */
export function providerUsesSidecarPromptSuggestions(provider: string): boolean {
  return !NATIVE_PROMPT_SUGGESTION_PROVIDERS.has(provider)
}

export function extractUserMessagePlainText(message: AgentJournalMessageItem): string {
  const parts: string[] = []
  for (const block of message.blocks) {
    if (block.type === 'text' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n').trim()
}

export function isHumanPromptMessage(
  message: AgentJournalMessageItem,
  allowAgentAuthored = false
): boolean {
  if (message.role !== 'user') {
    return false
  }
  if (
    (!allowAgentAuthored && message.from !== undefined) ||
    message.command !== undefined ||
    message.sentAs === 'goal'
  ) {
    return false
  }
  const text = extractUserMessagePlainText(message)
  if (!text || text.startsWith('/')) {
    return false
  }
  return true
}

export function isEligibleSidecarSuggestionTurn(input: {
  provider: string
  turn: AgentJournalTurnLifecycle
  recovered?: boolean
  userMessage: AgentJournalMessageItem | null
  hasPendingInteraction: boolean
  hasRunningBackgroundWork: boolean
  /** A native-suggestion provider started without suggestions uses the fallback, including after an agent-sent message. */
  fallbackForNative?: boolean
}): boolean {
  if (!input.fallbackForNative && !providerUsesSidecarPromptSuggestions(input.provider)) {
    return false
  }
  if (input.recovered || input.turn.state !== 'completed') {
    return false
  }
  if (input.turn.originTurnItemId !== undefined || input.turn.steered === true) {
    return false
  }
  if (input.hasPendingInteraction || input.hasRunningBackgroundWork) {
    return false
  }
  if (
    !input.userMessage ||
    !isHumanPromptMessage(input.userMessage, input.fallbackForNative === true)
  ) {
    return false
  }
  return true
}
