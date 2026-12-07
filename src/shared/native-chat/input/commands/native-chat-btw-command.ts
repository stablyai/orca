// `/btw`: ephemeral inline read-only side question in the active chat pane, never written to journal.

import type { SlashCommandSuggestion } from './native-chat-slash-commands'

export const NATIVE_CHAT_BTW_COMMAND = 'btw'

export function isNativeChatBtwCommand(
  name: string | null
): name is typeof NATIVE_CHAT_BTW_COMMAND {
  return name === NATIVE_CHAT_BTW_COMMAND
}

/** `/btw [question]` as the whole message; null for anything else. */
export function parseNativeChatBtwDraft(draft: string): { question: string } | null {
  const match = /^\/btw(?:\s+([\s\S]*))?$/i.exec(draft.trim())
  return match ? { question: match[1]?.trim() ?? '' } : null
}

const LEADING_SESSION_COMMANDS = new Set(['compact', 'clear', 'new'])

/** Orca's `/btw` row replaces the agent's own `btw`, sitting right after top session controls. */
export function withNativeChatBtwCommand(
  commands: readonly SlashCommandSuggestion[],
  copy: { description: string; argumentHint: string; unavailableReason?: string | null }
): SlashCommandSuggestion[] {
  const row: SlashCommandSuggestion = {
    name: NATIVE_CHAT_BTW_COMMAND,
    description: copy.unavailableReason ?? copy.description,
    argumentHint: copy.argumentHint,
    orcaOwned: true
  }
  const rest = commands.filter(({ name }) => !isNativeChatBtwCommand(name))
  let insertAt = 0
  while (insertAt < rest.length && LEADING_SESSION_COMMANDS.has(rest[insertAt].name)) {
    insertAt += 1
  }
  return [...rest.slice(0, insertAt), row, ...rest.slice(insertAt)]
}
