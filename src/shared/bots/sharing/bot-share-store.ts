// Each agent's shares, saved apart from its record (the profile's `botShares`, by agent id). A build
// that predates them reads agent records with a closed schema and would save them back without their
// shares; it leaves a profile key it doesn't know as it was.
import type { Bot } from '../../bot-types'
import {
  BOT_MAX_SHARES,
  BotShareSchema,
  BotSharesSchema,
  savedBotShare,
  type BotShare
} from './bot-team-shares'
import { isTeamShareId } from './bot-share-role'
import { isPlainRecord } from '../../validation/plain-record'

/** Fields an earlier preview kept on the agent record; they move here once, on load. */
const BOT_RECORD_SHARE_FIELDS = ['shares', 'sharePeopleOrder'] as const

/** By agent id. An entry is `{ shares, ...fields a newer build added }`, saved as this build found it
 *  except for the shares it reads. */
export type BotShareStore = Record<string, unknown>

type BotShareEntry = {
  shares: BotShare[]
  /** Shares this build can't read, saved back as they were. */
  unread: unknown[]
  /** The entry's other fields, saved back as they were. */
  rest: Record<string, unknown>
}

/** Lowest first: the level the owner picked for a person counts over a row without one. */
const rowRank = (share: BotShare): number =>
  ['member', 'admin', undefined].indexOf(share.level) + (isTeamShareId(share.shareId) ? 0.5 : 0)

/** Somebody has two rows once an older Orca, which can't read a Member's, gave them another: one counts. */
function countsForPerson(share: BotShare, shares: readonly BotShare[]): boolean {
  const theirs = shares.filter(
    (other) =>
      other.kind === 'account' && share.kind === 'account' && other.accountId === share.accountId
  )
  return theirs.length < 2 || theirs.toSorted((a, b) => rowRank(a) - rowRank(b))[0] === share
}

/** Null for an entry this build can't read at all: it is left as it is and joined to no agent. */
function readBotShareEntry(entry: unknown): BotShareEntry | null {
  if (!isPlainRecord(entry) || !Array.isArray(entry.shares)) {
    return null
  }
  const { shares: saved, ...rest } = entry
  const read: BotShare[] = []
  const unread: unknown[] = []
  for (const raw of saved) {
    const share = BotShareSchema.safeParse(raw)
    // Known fields as this build reads them, over the share's own: a newer build's fields stay.
    if (share.success && isPlainRecord(raw)) {
      const { kind: _kind, ...fields } = raw
      const kept: BotShare = { ...fields, ...share.data }
      read.push(kept)
    } else {
      unread.push(raw)
    }
  }
  const counted = read.filter((share) => countsForPerson(share, read))
  const shares = counted.slice(0, BOT_MAX_SHARES)
  return { shares, unread: [...unread, ...counted.slice(BOT_MAX_SHARES).map(savedBotShare)], rest }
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
    return bot.shares ? { ...bot, shares: BotSharesSchema.parse(bot.shares) } : bot
  }
  const { shares: _record, ...rest } = bot
  return entry.shares.length > 0 ? { ...rest, shares: entry.shares } : rest
}

/** A record that keeps its shares itself, each as it is saved. */
export function withSavedShares(bot: Bot): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only saved, and read back by BotSharesSchema.
  return bot.shares ? { ...bot, shares: bot.shares.map(savedBotShare) as BotShare[] } : bot
}

/** Refuses to make somebody a Member where the record keeps the shares: an older Orca drops such a row
 *  there, or reads it as full access. */
export function assertMembersKept(before: Bot | undefined, next: Bot, store: unknown): void {
  const were = new Set(
    before?.shares?.flatMap(({ level, shareId }) => (level === 'member' ? [shareId] : []))
  )
  if (
    next.shares?.some(({ level, shareId }) => level === 'member' && !were.has(shareId)) &&
    !sharesLiveInStore(store, next.id)
  ) {
    throw new Error('Orca couldn’t save that on this computer. Update Orca and try again.')
  }
}

/** The records to save, with no share fields, and the store holding each agent's shares. An entry
 *  this build can't read is kept and the agent's shares are not saved over it. */
export function splitBotShares(
  bots: readonly Bot[],
  store: BotShareStore | undefined
): { records: Bot[]; store: BotShareStore | undefined } {
  if (store !== undefined && !isPlainRecord(store)) {
    return { records: bots.map(withSavedShares), store }
  }
  const next: BotShareStore = { ...store }
  const records = bots.map((bot) => {
    if (!sharesLiveInStore(next, bot.id)) {
      return withSavedShares(bot)
    }
    const entry = readBotShareEntry(next[bot.id])
    const shares = [...(bot.shares ?? []).map(savedBotShare), ...(entry?.unread ?? [])]
    const rest = entry?.rest ?? {}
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
  const { shares: _shares, sharePeopleOrder: _order, ...record } = bot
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
