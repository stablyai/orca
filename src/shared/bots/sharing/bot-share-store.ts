// Each agent's shares, saved apart from its record (the profile's `botShares`, by agent id). A build
// that predates them reads agent records with a closed schema and would save them back without their
// shares; it leaves a profile key it doesn't know as it was.
import type { Bot } from '../../bot-types'
import { BOT_MAX_SHARES, BotShareSchema, type BotShare } from './bot-team-shares'
import { BotSharePageShowsSchema, type BotSharePageShows } from './bot-share-page'
import { isTeamShareId } from './bot-share-role'
import { viewOnlyLimits, viewOnlySharesBeside } from './bot-view-only-shares'
import { isPlainRecord } from '../../validation/plain-record'

/** Fields a record is never saved with while its entry can be read; one found on a record (an earlier
 *  preview's, or saved beside an entry that couldn't be) moves here once, on load. */
const BOT_RECORD_SHARE_FIELDS = [
  'shares',
  'sharePeopleOrder',
  'viewOnlyShares',
  'sharePage'
] as const

/** By agent id. An entry is `{ shares, viewOnlyShares?, sharePage?, ...fields a newer build added }`,
 *  saved as this build found it except for what it reads. A build that knows only `shares` keeps the
 *  view-only people as they were and gives them nothing. */
export type BotShareStore = Record<string, unknown>

type BotShareEntry = {
  shares: BotShare[]
  /** Shares this build can't read, saved back as they were. */
  unread: unknown[]
  viewOnlyShares: BotShare[]
  /** The same for the view-only list; one that is no list at all is saved back whole. */
  unreadViewOnly: unknown
  sharePage: BotSharePageShows | undefined
  /** The entry's other fields, saved back as they were. */
  rest: Record<string, unknown>
}

/** Null for an entry this build can't read at all: it is left as it is and joined to no agent. */
function readBotShareEntry(entry: unknown): BotShareEntry | null {
  if (!isPlainRecord(entry) || !Array.isArray(entry.shares)) {
    return null
  }
  const { shares: saved, viewOnlyShares: savedViewOnly, sharePage, ...rest } = entry
  const { shares, unread } = readShares(saved)
  const viewOnly = Array.isArray(savedViewOnly) ? readShares(savedViewOnly) : null
  const viewOnlyShares = viewOnlySharesBeside(shares, viewOnly?.shares ?? [])
  const leftOver = (share: BotShare) =>
    isTeamShareId(share.shareId) && viewOnlyLimits({ viewOnlyShares }, share)
  return {
    // An older Orca can give a View only person a share through the team: gone with the next save.
    shares: shares.filter((share) => !leftOver(share)),
    unread,
    viewOnlyShares,
    unreadViewOnly: viewOnly ? viewOnly.unread : savedViewOnly,
    sharePage: BotSharePageShowsSchema.safeParse(sharePage).data,
    rest
  }
}

function readShares(saved: readonly unknown[]): { shares: BotShare[]; unread: unknown[] } {
  const shares: BotShare[] = []
  const unread: unknown[] = []
  for (const raw of saved) {
    const share = BotShareSchema.safeParse(raw)
    // Known fields as this build reads them, over the share's own: a newer build's fields stay.
    if (share.success && isPlainRecord(raw) && shares.length < BOT_MAX_SHARES) {
      const kept: BotShare = { ...raw, ...share.data }
      shares.push(kept)
    } else {
      unread.push(raw)
    }
  }
  return { shares, unread }
}

/** The view-only list as saved: the people, then what this build couldn't read. */
function savedViewOnlyShares(
  shares: readonly BotShare[],
  unread: unknown
): { viewOnlyShares?: unknown } {
  if (unread !== undefined && !Array.isArray(unread)) {
    return { viewOnlyShares: shares.length > 0 ? [...shares] : unread }
  }
  const all: unknown[] = [...shares, ...(unread ?? [])]
  return all.length > 0 ? { viewOnlyShares: all } : {}
}

/** Whether this build keeps `botId`'s shares in the store. Not when the store, or that agent's entry,
 *  is a shape it can't read: that agent's shares stay on its record, as before the store, and the
 *  store is left as it was. */
export function sharesLiveInStore(store: unknown, botId: string): boolean {
  if (store === undefined) {
    return true
  }
  if (!isPlainRecord(store)) {
    return false
  }
  return store[botId] === undefined || readBotShareEntry(store[botId]) !== null
}

/** The store without `botId`'s entry; a store of a shape this build can't read is kept as it was. */
export function removeBotShares(
  store: BotShareStore | undefined,
  botId: string
): BotShareStore | undefined {
  if (!isPlainRecord(store) || !(botId in store)) {
    return store
  }
  const { [botId]: _removed, ...rest } = store
  return Object.keys(rest).length > 0 ? rest : undefined
}

/** The agent with its saved shares; an agent with no entry keeps what its record carries. */
export function withStoredBotShares(bot: Bot, store: BotShareStore | undefined): Bot {
  const entry = isPlainRecord(store) ? readBotShareEntry(store[bot.id]) : null
  if (!entry) {
    return bot
  }
  const { shares: _record, viewOnlyShares: _viewOnly, sharePage: _page, ...rest } = bot
  return {
    ...rest,
    ...(entry.shares.length > 0 ? { shares: entry.shares } : {}),
    ...(entry.viewOnlyShares.length > 0 ? { viewOnlyShares: entry.viewOnlyShares } : {}),
    ...(entry.sharePage ? { sharePage: entry.sharePage } : {})
  }
}

/** The records to save, with no share fields, and the store holding each agent's shares. An entry
 *  this build can't read is kept and the agent's shares are not saved over it. */
export function splitBotShares(
  bots: readonly Bot[],
  store: BotShareStore | undefined
): { records: Bot[]; store: BotShareStore | undefined } {
  if (store !== undefined && !isPlainRecord(store)) {
    return { records: [...bots], store }
  }
  const next: BotShareStore = { ...store }
  const records = bots.map((bot) => {
    if (!sharesLiveInStore(next, bot.id)) {
      return bot
    }
    const entry = readBotShareEntry(next[bot.id])
    const shares = [...(bot.shares ?? []), ...(entry?.unread ?? [])]
    const rest = {
      ...entry?.rest,
      ...savedViewOnlyShares(bot.viewOnlyShares ?? [], entry?.unreadViewOnly),
      ...(bot.sharePage ? { sharePage: bot.sharePage } : {})
    }
    if (shares.length > 0 || Object.keys(rest).length > 0) {
      next[bot.id] = { ...rest, shares }
    } else {
      delete next[bot.id]
    }
    return withoutRecordShareFields(bot)
  })
  return { records, store: Object.keys(next).length > 0 ? next : undefined }
}

/** The agent's record as saved: without the share fields the store holds. */
export function withoutRecordShareFields(bot: Bot & { sharePeopleOrder?: unknown }): Bot {
  if (!BOT_RECORD_SHARE_FIELDS.some((field) => field in bot)) {
    return bot
  }
  const {
    shares: _shares,
    sharePeopleOrder: _order,
    viewOnlyShares: _viewOnly,
    sharePage: _page,
    ...record
  } = bot
  return record
}

/** Moves share fields an earlier preview saved on agent records into the store, once. A share already
 *  in the store wins; a record's share the store lacks joins it, so a move never loses one. */
export function moveRecordSharesToStore(
  rawRecords: readonly unknown[],
  store: BotShareStore | undefined
): { store: BotShareStore | undefined; moved: boolean } {
  if (store !== undefined && !isPlainRecord(store)) {
    return { store, moved: false }
  }
  const next: BotShareStore = { ...store }
  let moved = false
  for (const raw of rawRecords) {
    if (!isPlainRecord(raw) || typeof raw.id !== 'string') {
      continue
    }
    const fields = BOT_RECORD_SHARE_FIELDS.filter((field) => raw[field] !== undefined)
    if (fields.length === 0) {
      continue
    }
    if (!sharesLiveInStore(next, raw.id)) {
      continue
    }
    moved = true
    const saved = next[raw.id]
    const current = isPlainRecord(saved) ? saved : {}
    const currentShares: unknown[] = Array.isArray(current.shares) ? current.shares : []
    const recordShares = Array.isArray(raw.shares) ? raw.shares : []
    const ids = new Set(
      currentShares.flatMap((share) =>
        isPlainRecord(share) && typeof share.shareId === 'string' ? [share.shareId] : []
      )
    )
    const merged: Record<string, unknown> = {
      ...current,
      shares: [
        ...currentShares,
        ...recordShares.filter(
          (share) =>
            !isPlainRecord(share) || typeof share.shareId !== 'string' || !ids.has(share.shareId)
        )
      ]
    }
    for (const field of fields) {
      if (field !== 'shares' && merged[field] === undefined) {
        merged[field] = raw[field]
      }
    }
    next[raw.id] = merged
  }
  return { store: Object.keys(next).length > 0 ? next : undefined, moved }
}
