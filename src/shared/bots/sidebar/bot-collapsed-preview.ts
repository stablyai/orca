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

/**
 * The signal a collapsed face paints. Unlike botPreviewSignal (which ranks
 * unread above working for ordering), a working bot keeps its working ring
 * when its home chat is also unread: the collapsed strip has no unread
 * indicator, so letting unread win would make a working bot look idle.
 * Attention still takes precedence over working.
 */
export function botPreviewFaceSignal(bot: BotPreviewFacts): BotPreviewSignal {
  if (bot.attention || botStatusNeedsAttention(bot.status)) {
    return 'attention'
  }
  if (bot.status === 'working' || bot.status === 'monitoring') {
    return 'working'
  }
  return bot.unread ? 'unread' : null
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

export function summarizeBotPreview(bots: readonly BotPreviewFacts[]) {
  return {
    total: bots.length,
    attention: bots.filter((bot) => botPreviewSignal(bot) === 'attention').length,
    unread: bots.filter((bot) => bot.unread).length,
    working: bots.filter((bot) => bot.status === 'working' || bot.status === 'monitoring').length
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
