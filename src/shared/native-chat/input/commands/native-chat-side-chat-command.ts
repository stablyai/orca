// `/side` and its alias `/btw`: ask a side question in a fork beside the chat, shared by desktop and phone.

import type { SlashCommandSuggestion } from './native-chat-slash-commands'

export const NATIVE_CHAT_SIDE_CHAT_COMMANDS = ['side', 'btw'] as const

export function isNativeChatSideChatCommand(
  name: string | null
): name is (typeof NATIVE_CHAT_SIDE_CHAT_COMMANDS)[number] {
  return NATIVE_CHAT_SIDE_CHAT_COMMANDS.some((command) => command === name)
}

const SIDE_CHAT_COMMAND = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/i
const BLOCKQUOTE_LINE = /^ {0,3}>/

/** `/side [question]` or `/btw [question]` as the whole message, optionally below a leading
 *  Markdown blockquote (Add to chat); the quote stays part of the side question. */
export function parseNativeChatSideChatDraft(draft: string): { question: string } | null {
  const trimmed = draft.trim()
  const match = SIDE_CHAT_COMMAND.exec(trimmed)
  if (match) {
    return { question: match[1]?.trim() ?? '' }
  }
  const lines = trimmed.split(/\r\n|[\r\n\u2028\u2029]/)
  const quoteEnd = lines.findIndex((line) => !BLOCKQUOTE_LINE.test(line))
  if (quoteEnd <= 0) {
    return null
  }
  let commandStart = quoteEnd
  while (commandStart < lines.length && !lines[commandStart]!.trim()) {
    commandStart++
  }
  if (commandStart >= lines.length) {
    return null
  }
  const command = SIDE_CHAT_COMMAND.exec(lines.slice(commandStart).join('\n'))
  if (!command) {
    return null
  }
  const quote = lines.slice(0, quoteEnd).join('\n')
  const question = command[1]?.trim() ?? ''
  return { question: question ? `${quote}\n\n${question}` : quote }
}

/** Orca's rows replace the agent's own `side` and `btw`; while unavailable they say why. */
export function withNativeChatSideChatCommands(
  commands: readonly SlashCommandSuggestion[],
  copy: { side: string; btw: string; argumentHint: string; unavailableReason: string | null }
): SlashCommandSuggestion[] {
  const rows = NATIVE_CHAT_SIDE_CHAT_COMMANDS.map((name): SlashCommandSuggestion => ({
    name,
    description: copy.unavailableReason ?? copy[name],
    argumentHint: copy.argumentHint,
    orcaOwned: true
  }))
  // Ahead of the agent's own, as Orca's built-ins are, so a long catalog never pushes them out.
  return [...rows, ...commands.filter(({ name }) => !isNativeChatSideChatCommand(name))]
}
