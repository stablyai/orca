import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import { rollUpBotStatus } from './bot-sidebar-workspaces'

export type BotPreviewFacts = {
  status: WorktreeStatus
  unread: boolean
  paused: boolean
  attention?: boolean
}
export type BotPreviewSignal = 'attention' | 'unread' | 'working' | null

export function botPreviewSignal(bot: BotPreviewFacts): BotPreviewSignal {
  if (bot.attention || botStatusNeedsAttention(bot.status)) {
    return 'attention'
  }
  if (bot.unread) {
    return 'unread'
  }
  return bot.status === 'working' || bot.status === 'monitoring' ? 'working' : null
}

const PRIORITY = { attention: 0, unread: 1, working: 2 }

/** Lower ranks first: Needs you, unread, working, then quiet; the folded faces and Agent Activity share it. */
export function botPreviewSignalPriority(signal: BotPreviewSignal): number {
  return signal === null ? 3 : PRIORITY[signal]
}

/** Needs you first, then the other pins, then the rest by signal. Ties keep pin order, then the host's saved order. */
export function rankBotsForPreview<T extends BotPreviewFacts>(
  bots: readonly T[],
  pinned: readonly T[]
): T[] {
  const pins = new Set(pinned)
  const rankOf = (bot: T): number => {
    const signal = botPreviewSignal(bot)
    if (signal === 'attention') {
      return 0
    }
    return pins.has(bot) ? 1 : 1 + botPreviewSignalPriority(signal)
  }
  return [...pins, ...bots.filter((bot) => !pins.has(bot))]
    .map((bot) => ({ bot, rank: rankOf(bot) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ bot }) => bot)
}

export function summarizeBotPreview(
  bots: readonly (BotPreviewFacts & { hostDown?: string | null })[]
) {
  const reachable = bots.filter((bot) => !bot.hostDown)
  return {
    total: bots.length,
    attention: reachable.filter((bot) => botPreviewSignal(bot) === 'attention').length,
    unread: reachable.filter((bot) => bot.unread).length,
    working: reachable.filter((bot) => bot.status === 'working' || bot.status === 'monitoring')
      .length
  }
}

export function botStatusNeedsAttention(status: WorktreeStatus): boolean {
  return status === 'permission' || status === 'failed' || status === 'unconfirmed'
}

/** A bot's face in the folded header: the busiest of it and its workspaces. Unread is its home's
 *  alone; new Up next suggestions aren't messages, so the row counts them on its own. */
export function botPreviewFacts(input: {
  own: WorktreeStatus
  workspaces: readonly WorktreeStatus[]
  homeUnread: boolean
  paused: boolean
}): BotPreviewFacts {
  return {
    status: rollUpBotStatus(input.own, input.workspaces),
    attention: [input.own, ...input.workspaces].some(botStatusNeedsAttention),
    unread: input.homeUnread,
    paused: input.paused
  }
}
