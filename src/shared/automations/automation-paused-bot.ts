import type { AutomationBotTarget } from '../automation-bot-target'

/** The paused bot stopping an automation that is itself on; the automation keeps its own switch. */
export function automationPausedBot<B extends { id: string; paused?: boolean }>(
  automation: { enabled: boolean; bot?: Pick<AutomationBotTarget, 'botId'> },
  bots: readonly B[]
): B | null {
  const botId = automation.bot?.botId
  return (automation.enabled && botId && bots.find((bot) => bot.id === botId && bot.paused)) || null
}
