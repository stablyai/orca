import type { Bot } from '../../bot-types'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../workspace/identity/workspace-scope'

type BotPositions = {
  byId: ReadonlyMap<string, number>
  byHome: ReadonlyMap<string, number>
}

// One lazy index per published snapshot, shared across session hooks and host lookups.
const immutableBotSnapshots = new WeakMap<object, BotPositions | null>()

/** Marks an array owned by Store/BotPersistence as never mutated in place after publication. */
export function markImmutableBotSnapshot<T extends readonly unknown[]>(items: T): T {
  if (!immutableBotSnapshots.has(items)) {
    immutableBotSnapshots.set(items, null)
  }
  return items
}

export function isImmutableBotSnapshot(items: readonly unknown[] | undefined): boolean {
  return items !== undefined && immutableBotSnapshots.has(items)
}

/** Places `all` in `order` (first occurrence wins; unranked entries follow in their relative order). */
export function orderBotsBySavedOrder(all: Bot[], order: readonly string[]): Bot[] {
  if (all.length <= 1 || order.length === 0) {
    return all
  }
  const byId = new Map<string, Bot>()
  for (const bot of all) {
    byId.set(bot.id, bot)
  }
  if (byId.size === all.length) {
    const ordered: Bot[] = []
    for (const id of order) {
      const bot = byId.get(id)
      if (bot) {
        ordered.push(bot)
        byId.delete(id)
      }
    }
    for (const bot of byId.values()) {
      ordered.push(bot)
    }
    return ordered
  }
  const rankById = new Map<string, number>()
  for (let index = 0; index < order.length; index += 1) {
    const id = order[index]
    if (id !== undefined && !rankById.has(id)) {
      rankById.set(id, index)
    }
  }
  return all.sort(
    (a, b) => (rankById.get(a.id) ?? order.length) - (rankById.get(b.id) ?? order.length)
  )
}

type IndexedBotEntry<B> = {
  bot: B
  id: string
  folderWorkspaceId: string
}

function sameEntries<B extends Pick<Bot, 'id' | 'folderWorkspaceId'>>(
  entries: readonly IndexedBotEntry<B>[],
  current: readonly B[]
): boolean {
  return (
    entries.length === current.length &&
    entries.every((entry, index) => {
      const candidate = current[index]
      return (
        candidate === entry.bot &&
        candidate.id === entry.id &&
        candidate.folderWorkspaceId === entry.folderWorkspaceId
      )
    })
  )
}

export type BotLookupIndex<B extends Pick<Bot, 'id' | 'folderWorkspaceId'>> = {
  byId: (botId: string) => B | undefined
  byHome: (workspaceId: string | null | undefined) => B | null
  byHomeList: (workspaceId: string | null | undefined) => readonly B[]
  hasId: (botId: string) => boolean
}

const EMPTY_BOTS: readonly never[] = []

/** O(1) bot lookup by id and `folder:<id>` home; re-validates unbranded caller arrays for test seams. */
export function createBotLookupIndex<B extends Pick<Bot, 'id' | 'folderWorkspaceId'>>(
  readBots: () => readonly B[]
): BotLookupIndex<B> {
  let cached: {
    bots: readonly B[]
    entries: readonly IndexedBotEntry<B>[]
    positions: BotPositions
  } | null = null

  const positions = (current: readonly B[]): BotPositions => {
    const shared = immutableBotSnapshots.get(current)
    if (shared !== undefined) {
      cached = null
      if (shared) {
        return shared
      }
    } else if (cached?.bots === current && sameEntries(cached.entries, current)) {
      return cached.positions
    }
    const byId = new Map<string, number>()
    const byHome = new Map<string, number>()
    const entries: IndexedBotEntry<B>[] | null = shared === undefined ? [] : null
    for (const [index, bot] of current.entries()) {
      entries?.push({ bot, id: bot.id, folderWorkspaceId: bot.folderWorkspaceId })
      if (!byId.has(bot.id)) {
        byId.set(bot.id, index)
      }
      const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
      if (!byHome.has(homeKey)) {
        byHome.set(homeKey, index)
      }
    }
    const result = { byId, byHome }
    if (entries) {
      cached = { bots: current, entries, positions: result }
    } else {
      immutableBotSnapshots.set(current, result)
    }
    return result
  }

  const lookup = (field: keyof BotPositions, key: string) => {
    const bots = readBots()
    const index = positions(bots)[field].get(key)
    return index === undefined ? undefined : bots[index]
  }

  const byHome = (workspaceId: string | null | undefined): B | null =>
    workspaceId && parseWorkspaceKey(workspaceId)?.type === 'folder'
      ? (lookup('byHome', workspaceId) ?? null)
      : null

  return {
    byId: (botId) => lookup('byId', botId),
    byHome,
    byHomeList: (workspaceId) => {
      const bot = byHome(workspaceId)
      return bot ? [bot] : EMPTY_BOTS
    },
    hasId: (botId) => positions(readBots()).byId.has(botId)
  }
}
