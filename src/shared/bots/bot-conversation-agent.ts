import { GatewayAgentId } from './bot-record-schemas'

type ConversationBot = { agent: string; gatewayAgent?: unknown }

// A bot conversation must use its own immutable binding, never the ordinary session default.
export function canStartBotConversation(bot: ConversationBot, agent: string): boolean {
  return (
    agent !== 'openclaw' ||
    (bot.agent === 'openclaw' && GatewayAgentId.safeParse(bot.gatewayAgent).success)
  )
}

export function assertBotConversationAgent(bot: ConversationBot, agent: string): void {
  if (!canStartBotConversation(bot, agent)) {
    throw new Error(
      'OpenClaw requires a Gateway agent. Ask the owner to use a separately bound OpenClaw bot.'
    )
  }
}
