import type { BotGroup } from './bot-group-schema'
import type { BotGroupRoomStatus } from './bot-group-status'

export type { BotGroupRoomStatus } from './bot-group-status'

/** Threads idle and read stay directly visible while their last activity is within one day. */
export const BOT_GROUP_ACTIVE_THREAD_WINDOW_MS = 24 * 60 * 60 * 1000

/** Maximum active threads shown directly before overflow folds into "Show N older". */
export const BOT_GROUP_MAX_DIRECT_THREADS = 5

export type BotGroupRoomLatestAt = Readonly<Record<string, number>>

export type BotGroupRoomTimestampSource = Pick<
  BotGroup,
  'id' | 'createdAt' | 'latest' | 'threads'
> & {
  roomLatestAt?: BotGroupRoomLatestAt
}

export type BotGroupRoomItem = {
  id: string
  isMain: boolean
  /** Effective room timestamp in epoch ms; optional for Main when unavailable. */
  at?: number | null
  status: BotGroupRoomStatus
}

export type BotGroupRoomSplit<T extends BotGroupRoomItem = BotGroupRoomItem> = {
  /** False when the group has no threads (only Main); callers render neither fold toggle nor list. */
  hasThreads: boolean
  /** Main first, then up to 5 active threads (plus frontRoomId if outside top 5). Empty when hasThreads is false. */
  visible: T[]
  /** Remaining threads folded under "Show N older", sorted newest-to-oldest. Empty when hasThreads is false. */
  older: T[]
}

function finiteTime(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Effective timestamp for a room: `roomLatestAt` when present, falling back to `createdAt` (or `latest.at` on legacy hosts without `roomLatestAt`) for Main and `createdAt` for threads. */
export function resolveBotGroupRoomAt(
  group: BotGroupRoomTimestampSource,
  roomId: string,
  roomLatestAt: BotGroupRoomLatestAt | undefined = group.roomLatestAt
): number | undefined {
  if (roomId === group.id || roomId === '') {
    if (roomLatestAt !== undefined) {
      return finiteTime(roomLatestAt['']) ?? finiteTime(group.createdAt)
    }
    return finiteTime(group.latest?.at) ?? finiteTime(group.createdAt)
  }
  const thread = group.threads?.find((candidate) => candidate.id === roomId)
  if (!thread) {
    return undefined
  }
  return finiteTime(roomLatestAt?.[thread.id]) ?? finiteTime(thread.createdAt)
}

/** Whether a thread counts as active: waiting on permission, working, unread, or active within 24h. */
export function isBotGroupThreadActive(
  room: Pick<BotGroupRoomItem, 'at' | 'status'>,
  now: number
): boolean {
  if (room.status === 'permission' || room.status === 'working' || room.status === 'unread') {
    return true
  }
  const at = finiteTime(room.at)
  return at !== undefined && now - at < BOT_GROUP_ACTIVE_THREAD_WINDOW_MS
}

function compareThreadsNewestFirst(a: BotGroupRoomItem, b: BotGroupRoomItem): number {
  const aAt = finiteTime(a.at) ?? Number.NEGATIVE_INFINITY
  const bAt = finiteTime(b.at) ?? Number.NEGATIVE_INFINITY
  if (bAt !== aAt) {
    return bAt > aAt ? 1 : -1
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Partition and sort a group's rooms for the sidebar list: Main fixed first, threads newest-to-oldest,
 *  up to 5 active threads directly visible (plus the foreground thread if outside top 5), rest in `older`. */
export function splitBotGroupRooms<T extends BotGroupRoomItem>(
  rooms: readonly T[],
  now: number,
  frontRoomId?: string | null
): BotGroupRoomSplit<T> {
  const main = rooms.find((room) => room.isMain)
  const threads = rooms.filter((room) => !room.isMain)
  if (threads.length === 0) {
    return { hasThreads: false, visible: [], older: [] }
  }
  const sortedThreads = [...threads].sort(compareThreadsNewestFirst)
  const directIds = new Set<string>()
  for (const thread of sortedThreads) {
    if (directIds.size >= BOT_GROUP_MAX_DIRECT_THREADS) {
      break
    }
    if (isBotGroupThreadActive(thread, now)) {
      directIds.add(thread.id)
    }
  }
  if (frontRoomId && sortedThreads.some((thread) => thread.id === frontRoomId)) {
    directIds.add(frontRoomId)
  }
  const directThreads: T[] = []
  const older: T[] = []
  for (const thread of sortedThreads) {
    if (directIds.has(thread.id)) {
      directThreads.push(thread)
    } else {
      older.push(thread)
    }
  }
  return {
    hasThreads: true,
    visible: main ? [main, ...directThreads] : directThreads,
    older
  }
}
