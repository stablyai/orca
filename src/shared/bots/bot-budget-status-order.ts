import type { BotDailyBudgetStatus } from './bot-daily-budget'

export function latestBotBudgetStatus(
  current: BotDailyBudgetStatus | null,
  next: BotDailyBudgetStatus
): BotDailyBudgetStatus {
  if (current?.botId !== next.botId) {
    return next
  }
  const revision = current.policy?.revision ?? 0
  const nextRevision = next.policy?.revision ?? 0
  return revision > nextRevision ||
    (revision === nextRevision && current.observedAt > next.observedAt)
    ? current
    : next
}
