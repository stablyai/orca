import type { BotGroupItemsScope } from './bot-group-items-scope'

/** Groups kept on Everywhere; the oldest go first past this. Fits a phone page's 16 KB storage value. */
const EVERYWHERE_MAX = 100

/** Offline keeps the scope whose rows are already known; an online tap may pick either scope. */
export function nextBotGroupItemsScope(
  current: BotGroupItemsScope,
  next: BotGroupItemsScope,
  online: boolean
): BotGroupItemsScope | null {
  return online || next === current ? next : null
}

/** The groups on Everywhere with one group's scope set, newest last. */
export function withBotGroupItemsScope(
  everywhere: readonly string[],
  groupKey: string,
  scope: BotGroupItemsScope
): string[] {
  const rest = everywhere.filter((key) => key !== groupKey)
  return (scope === 'all' ? [...rest, groupKey] : rest).slice(-EVERYWHERE_MAX)
}

export function normalizeBotGroupItemsEverywhere(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((key): key is string => typeof key === 'string').slice(-EVERYWHERE_MAX)
    : []
}
