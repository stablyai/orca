import type { AgentSessionPromptSuggestion } from '../../agent-session/agent-session-wire'
import type { BotGroupMessage } from './bot-group-schema'

/** A member's suggestion fits only while its latest turn is the room's latest activity. */
export function currentBotGroupPromptSuggestion(
  messages: readonly BotGroupMessage[],
  sessionId: string | null | undefined,
  suggestion: AgentSessionPromptSuggestion | null | undefined
): AgentSessionPromptSuggestion | null {
  if (!sessionId || !suggestion) {
    return null
  }
  let latestActivity = -Infinity
  let lastMemberTurn: number | null = null
  for (const message of messages) {
    latestActivity = Math.max(latestActivity, message.createdAt)
    for (const turn of message.turns) {
      if (turn.endedAt === undefined) {
        continue
      }
      latestActivity = Math.max(latestActivity, turn.endedAt)
      if (turn.sessionId === sessionId) {
        lastMemberTurn =
          lastMemberTurn === null ? turn.endedAt : Math.max(lastMemberTurn, turn.endedAt)
      }
    }
  }
  return lastMemberTurn !== null && lastMemberTurn >= latestActivity ? suggestion : null
}
