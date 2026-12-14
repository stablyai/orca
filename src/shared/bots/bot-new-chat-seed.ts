import { MAX_CONTEXT_CHARS } from '../agent-session/requests/agent-session-context-budget'

/** A handoff carried into a new Home Chat is held to the budget Orca gives any handed-off context. */
export const BOT_NEW_CHAT_SEED_MAX_CHARS = MAX_CONTEXT_CHARS

/** The new Home Chat's first turn: the handoff the caller wrote, under a header naming the chat it
 *  replaces, so the agent can open that transcript when the handoff leaves something out. */
export function botNewChatSeedMessage(seed: string, replaced: string | null): string {
  const header = replaced
    ? `Orca: this Home Chat continues ${replaced} (\`orca bot chats open ${replaced}\` shows it). Its handoff follows.`
    : 'Orca: this Home Chat continues an earlier one. Its handoff follows.'
  return `${header}\n\n${seed}`
}
