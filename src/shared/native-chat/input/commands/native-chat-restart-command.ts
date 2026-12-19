// `/restart`: stop this chat's idle agent so its next message starts the installed program and reads
// the files it reads at launch, continuing the same conversation.

import type { SlashCommandSuggestion } from './native-chat-slash-commands'

export const NATIVE_CHAT_RESTART_COMMAND = 'restart'

/** Only `/restart` alone, with any trailing spaces, is Orca's. */
export function isNativeChatRestartDraft(draft: string): boolean {
  return /^\/restart\s*$/i.test(draft)
}

/** Orca's row replaces the agent's own `restart`, which is refused under the agent SDK.
 *  An unclassified `restart` stays: it may be a skill, and the picker hides its command row. */
export function withNativeChatRestartCommands(
  commands: readonly SlashCommandSuggestion[],
  description: string
): SlashCommandSuggestion[] {
  return [
    { name: NATIVE_CHAT_RESTART_COMMAND, description, orcaOwned: true },
    ...commands.filter(
      ({ name, kindUnspecified }) => name !== NATIVE_CHAT_RESTART_COMMAND || kindUnspecified
    )
  ]
}
