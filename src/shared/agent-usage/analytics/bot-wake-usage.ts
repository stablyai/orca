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

export function mergeBotWakeUsageRow(
  rows: Map<string, BotWakeUsageRow>,
  incoming: BotWakeUsageRow
): void {
  const key = JSON.stringify([incoming.source, incoming.detail])
  const previous = rows.get(key)
  if (!previous) {
    rows.set(key, { ...incoming, usage: { ...incoming.usage } })
    return
  }
  previous.wakes += incoming.wakes
  previous.usage.inputTokens += incoming.usage.inputTokens
  previous.usage.cacheCreationInputTokens += incoming.usage.cacheCreationInputTokens
  previous.usage.cacheReadInputTokens += incoming.usage.cacheReadInputTokens
  previous.usage.outputTokens += incoming.usage.outputTokens
}
