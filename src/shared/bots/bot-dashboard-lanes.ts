import type { BotPreviewSignal } from './bot-collapsed-preview'

export type BotDashboardLane = 'needsYou' | 'working' | 'waiting'

export const BOT_DASHBOARD_LANES: readonly BotDashboardLane[] = ['needsYou', 'working', 'waiting']

/** The Bots board's column for a bot: an unread reply is not a question, so it waits with the quiet bots. */
export function botDashboardLane(signal: BotPreviewSignal): BotDashboardLane {
  return signal === 'attention' ? 'needsYou' : signal === 'working' ? 'working' : 'waiting'
}

/** Case- and accent-insensitive match of every query word against any of the haystacks. */
export function matchesBotDashboardQuery(query: string, haystacks: readonly string[]): boolean {
  const fold = (text: string): string =>
    text
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) {
    return true
  }
  const text = fold(haystacks.join('\n'))
  return words.every((word) => text.includes(word))
}
