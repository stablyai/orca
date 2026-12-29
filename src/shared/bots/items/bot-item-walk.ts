// The items an open item steps through: the section it opened from, filters applied, in list order, fixed
// when it opened. In Closed, items not paged in yet count toward the total and are read as the walk
// reaches them; items arriving later (new, or moved since) show in the list after Back.
import type { BotItem } from './bot-items'
import { BOT_ITEM_GROUP_IDS, botItemGroupOf, type BotItemGroups } from '../bot-item-groups'

export type BotItemWalk = {
  /** Known members in list order: the loaded ones, then Closed ones as their pages arrive. */
  uids: readonly string[]
  /** Members on the host, the unloaded Closed ones included. */
  total: number
}

export type BotItemWalkStep =
  | { kind: 'open'; uid: string }
  /** The next member is a Closed item not paged in yet. */
  | { kind: 'page' }

/** The walk of the section holding `uid`, or null when no section lists it. Its total is the section
 *  header's count: Closed's counts the host's unloaded items too. */
export function botItemWalkOf(
  groups: BotItemGroups,
  closedTotal: number,
  uid: string
): BotItemWalk | null {
  const id = BOT_ITEM_GROUP_IDS.find((group) => groups[group].some((item) => item.uid === uid))
  if (!id) {
    return null
  }
  const uids = groups[id].map((item) => item.uid)
  const unloaded = id === 'closed' ? Math.max(0, closedTotal - uids.length) : 0
  return { uids, total: uids.length + unloaded }
}

/** Where `uid` is (0-based), or null when it isn't in the walk. */
export function botItemWalkIndex(walk: BotItemWalk, uid: string): number | null {
  const index = walk.uids.indexOf(uid)
  return index === -1 ? null : index
}

/** Whether a loaded item still needs an answer. Missing rows stay unknown so they are not skipped. */
export type NeedsYouFollowStatus = 'needs_you' | 'other' | 'unknown'

export function needsYouFollowStatus(
  item: BotItem | undefined,
  staleDays: number | null,
  now: number
): NeedsYouFollowStatus {
  if (!item) {
    return 'unknown'
  }
  return botItemGroupOf(item, staleDays, now) === 'needs_you' ? 'needs_you' : 'other'
}

/** The next item to open after the host accepted an answer. A failed send stays put. Items that
 *  still need an answer, and rows not loaded yet, are not skipped; rows known not to need one are. */
export function nextItemAfterAcceptedAnswer(
  submitted: boolean,
  following: readonly { uid: string; status: NeedsYouFollowStatus }[]
): string | null {
  if (!submitted) {
    return null
  }
  for (const item of following) {
    if (item.status === 'other') {
      continue
    }
    return item.uid
  }
  return null
}

/** The step from `uid`, or null at either end (there is no wrap-around). */
export function botItemWalkStep(
  walk: BotItemWalk,
  uid: string,
  direction: 1 | -1
): BotItemWalkStep | null {
  const index = botItemWalkIndex(walk, uid)
  if (index === null) {
    return null
  }
  const to = index + direction
  if (to < 0 || to >= walk.total) {
    return null
  }
  return to < walk.uids.length ? { kind: 'open', uid: walk.uids[to] } : { kind: 'page' }
}

/** Fills in unloaded members from a Closed page read since, de-duplicated by uid. Only the members
 *  counted at open are taken: an item closed after opening waits for Back. `ended` when the host has
 *  no more pages. */
export function botItemWalkExtend(
  walk: BotItemWalk,
  page: readonly BotItem[],
  ended: boolean
): BotItemWalk {
  const known = new Set(walk.uids)
  const unknown = walk.total - walk.uids.length
  const added = page
    .flatMap((item) => (known.has(item.uid) ? [] : [item.uid]))
    .slice(0, Math.max(0, unknown))
  const uids = added.length > 0 ? [...walk.uids, ...added] : walk.uids
  const total = ended ? uids.length : walk.total
  return uids === walk.uids && total === walk.total ? walk : { uids, total }
}

/** Without a deleted member. */
export function botItemWalkDrop(walk: BotItemWalk, uid: string): BotItemWalk {
  return walk.uids.includes(uid)
    ? { uids: walk.uids.filter((entry) => entry !== uid), total: walk.total - 1 }
    : walk
}

/** The row Back focuses: `uid`'s own, else the nearest walk member still listed after it, then
 *  before it, else the list's last row. */
export function botItemWalkReturnRow(
  walk: BotItemWalk | null,
  uid: string,
  listed: readonly string[]
): string | null {
  const shown = new Set(listed)
  if (shown.has(uid)) {
    return uid
  }
  const index = walk ? botItemWalkIndex(walk, uid) : null
  if (walk && index !== null) {
    const after = walk.uids.slice(index + 1).find((entry) => shown.has(entry))
    const before = walk.uids.slice(0, index).findLast((entry) => shown.has(entry))
    const near = after ?? before
    if (near) {
      return near
    }
  }
  return listed.at(-1) ?? null
}
