import { MAX_CONTEXT_CHARS } from '../agent-session/requests/agent-session-context-budget'

/** A handoff carried into a new Home Chat is held to the budget Orca gives any handed-off context. */
export const BOT_NEW_CHAT_SEED_MAX_CHARS = MAX_CONTEXT_CHARS

const SEED_HEADER = 'Orca: this Home Chat continues an earlier one. Its handoff follows.'

/** The new Home Chat's first turn: the handoff the caller wrote, under a header naming it as one. */
export function botNewChatSeedMessage(seed: string): string {
  return `${SEED_HEADER}\n\n${seed}`
}
