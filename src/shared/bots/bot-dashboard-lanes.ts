import type { WorktreeStatus } from '../worktree/row-display/worktree-status-rollup'

export type BotDashboardLane = 'needsYou' | 'working' | 'waiting'

export const BOT_DASHBOARD_LANES: readonly BotDashboardLane[] = ['needsYou', 'working', 'waiting']

/**
 * The Bots board's column for a bot. Needs you means something waits on its owner now: a question
 * or approval in its chats or workers, a Needs you item, a paired server's ask. A failed or
 * unconfirmed last turn is news, not a wait, and an unread reply is not a question: both wait with
 * the quiet bots, their mark on the card.
 */
export function botDashboardLane(bot: {
  /** A Needs you item or a paired server's ask, as its host last counted. */
  ownerAsked: boolean
  /** Its own and its workers' status, rolled up as its sidebar row's. */
  status: WorktreeStatus
  paused: boolean
  /** Its host is offline or connecting, so what it last said may be stale. */
  down: boolean
}): BotDashboardLane {
  if (bot.paused || bot.down) {
    return 'waiting'
  }
  if (bot.ownerAsked || bot.status === 'permission') {
    return 'needsYou'
  }
  return bot.status === 'working' || bot.status === 'monitoring' ? 'working' : 'waiting'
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
