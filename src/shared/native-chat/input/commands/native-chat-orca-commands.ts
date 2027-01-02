// Orca's own `/resume`, `/usage`, `/fork` and `/new-chat` rows, shared by desktop and phone; each client words them.

import type { SlashCommandSuggestion } from './native-chat-slash-commands'

export const NATIVE_CHAT_RESUME_COMMAND = 'resume'
export const NATIVE_CHAT_NEW_CHAT_COMMAND = 'new-chat'

const NEW_CHAT_DRAFT = /^\s*\/new-chat(?:\s+([\s\S]*))?$/i

/** Match a leading `/new-chat` draft and report whether any trailing text follows it. */
export function parseNativeChatNewChatDraft(
  draft: string
): { matched: true; hasTrailingText: boolean } | null {
  const match = NEW_CHAT_DRAFT.exec(draft)
  if (!match) {
    return null
  }
  return { matched: true, hasTrailingText: Boolean(match[1]?.trim()) }
}

/** Replace the agent's /resume catalog entry with Orca's, and /usage, /fork and /new-chat with Orca's
 *  where this chat runs them (a description is given). */
export function withNativeChatOrcaCommands(
  commands: readonly SlashCommandSuggestion[],
  copy: {
    resume: string
    resumeArgumentHint?: string
    usage?: string
    fork?: string
    newChat?: string
  }
): SlashCommandSuggestion[] {
  const resume: SlashCommandSuggestion = {
    name: NATIVE_CHAT_RESUME_COMMAND,
    description: copy.resume,
    ...(copy.resumeArgumentHint ? { argumentHint: copy.resumeArgumentHint } : {}),
    // OpenCode's session picker is /sessions; chats reach theirs through this row.
    aliases: ['sessions'],
    orcaOwned: true
  }
  let rows = [...commands]
  for (const [name, description] of [
    ['usage', copy.usage],
    ['fork', copy.fork],
    [NATIVE_CHAT_NEW_CHAT_COMMAND, copy.newChat]
  ] as const) {
    if (description !== undefined) {
      rows = [
        { name, description, orcaOwned: true },
        ...rows.filter((command) => command.name !== name)
      ]
    }
  }
  const at = rows.findIndex(({ name }) => name === NATIVE_CHAT_RESUME_COMMAND)
  return at === -1 ? [...rows, resume] : [...rows.slice(0, at), resume, ...rows.slice(at)]
}
