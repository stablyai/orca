import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS
} from '../agent-conversations/agent-conversation-contracts'

export const BOT_ASK_DEFAULT_TIMEOUT_MS = AGENT_WAIT_DEFAULT_MS
export const BOT_ASK_MAX_TIMEOUT_MS = AGENT_WAIT_MAX_MS
export const BOT_ASK_CLIENT_GRACE_MS = 10_000

export type BotAskStatus = 'done' | 'timed_out' | 'refused' | 'error'

export type BotAskOutcome = 'success' | 'failure' | 'cancellation' | null

export type BotAskResult = {
  bot: string
  botId: string
  ephemeral: boolean
  sessionId: string | null
  status: BotAskStatus
  outcome: BotAskOutcome
  reply: string | null
  provider: string
  model: string | null
  error?: string
  cleanedUp?: boolean
}
