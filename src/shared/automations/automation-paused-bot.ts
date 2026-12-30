import type { AutomationBotTarget } from '../automation-bot-target'

/** The paused one of its computer's `bots` stopping an automation or wait that is itself on. */
export function automationPausedBot<B extends { id: string; paused?: boolean }>(
  automation: { enabled: boolean; bot?: Pick<AutomationBotTarget, 'botId'> },
  bots: readonly B[]
): B | null {
  const botId = automation.bot?.botId
  return (automation.enabled && botId && bots.find((bot) => bot.id === botId && bot.paused)) || null
}
