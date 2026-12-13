import type { AgentSessionTokenUsage } from '../../agent-session/conversation-context/agent-session-context-usage'

export type BotWakeSource =
  | 'message'
  | 'bot-mail'
  | 'worker-report'
  | 'item'
  | 'scheduled'
  | 'manual-automation'
  | 'look-around'
  | 'external'
  | 'combined'
  | 'unknown'

export type BotWakeUsageRow = {
  source: BotWakeSource
  /** A saved name, never message text. */
  detail: string | null
  wakes: number
  usage: AgentSessionTokenUsage
}

export type BotWakeUsageReport = {
  bots: {
    id: string
    name: string
    rows: BotWakeUsageRow[]
    unmeasuredTurns: number
    unavailableChats: number
  }[]
}

export function botWakeTokens(usage: AgentSessionTokenUsage): number {
  return (
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens +
    usage.outputTokens
  )
}
