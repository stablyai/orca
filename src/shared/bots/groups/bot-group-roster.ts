import { parseBotAvatar } from '../../bot-avatar'
import type { Bot } from '../../bot-types'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { BotGroup, BotGroupRemoteMember, BotGroupTurn } from './bot-group-schema'
import type { BotGroupRoomRow } from './bot-group-room-order'
import { botHostKey } from '../hosts/bot-host-key'
import { structuralValuesEqual } from '../../collections/structural-value-equality'

type ListedBotRef = { id: string; hostId?: string }

type BotGroupRemoteRosterEntry = Omit<BotGroupRemoteMember, 'computer' | 'joinedAfter'>

export type BotGroupMemberBot<B extends ListedBotRef = ListedBotRef> = {
  bot: B | Bot
  /** The host-qualified identity saved in the group roster, even when the display bot came from another catalog. */
  ref: { hostId: ExecutionHostId; id: string }
}

/** The group update roster after removing one host-qualified member. */
export function botGroupRosterWithoutMember(
  group: Pick<BotGroup, 'hostId' | 'members' | 'remoteMembers'>,
  member: ListedBotRef
): { botIds: string[]; remoteBots?: BotGroupRemoteRosterEntry[] } {
  const key = botHostKey(member.hostId, member.id)
  const botIds = group.members
    .filter((entry) => botHostKey(group.hostId, entry.botId) !== key)
    .map((entry) => entry.botId)
  if (group.remoteMembers === undefined) {
    return { botIds }
  }
  const remoteBots = group.remoteMembers
    .filter(
      (entry) => botHostKey(toRuntimeExecutionHostId(entry.environmentId), entry.botId) !== key
    )
    .map(({ computer: _computer, joinedAfter: _joinedAfter, ...entry }) => entry)
  return { botIds, remoteBots }
}

/** A paired computer's member as the room saved it when it joined, for when that computer doesn't list it.
 *  `reachable` false: the room is on another computer, whose pairing this one can't address, so an
 *  upload, which stays on that computer, shows as letters. */
export function savedRemoteMemberBot(member: BotGroupRemoteMember, reachable = true): Bot {
  const bot: Omit<Bot, 'hostId'> & { hostId: ExecutionHostId } = {
    id: member.botId,
    hostId: toRuntimeExecutionHostId(member.environmentId),
    name: member.name,
    folder: member.botId,
    folderWorkspaceId: '',
    agent: member.agent,
    avatar: reachable || parseBotAvatar(member.avatar)?.kind !== 'upload' ? member.avatar : null,
    ...(member.avatarColor ? { avatarColor: member.avatarColor } : {}),
    ...(member.avatarOutfit ? { avatarOutfit: member.avatarOutfit } : {}),
    paused: false,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: member.chatSessionId,
    createdAt: 0,
    updatedAt: 0
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stored type names only the host's own `local`; a catalog stamps the listing host, as here.
  return bot as Bot
}

// Built once per listing array (store snapshots are immutable), so each row's lookups are O(members).
const hostKeyIndexes = new WeakMap<readonly ListedBotRef[], ReadonlyMap<string, number>>()

/** The listed bot with `id` on `hostId`; a bot listed without a host is the listing host's own. */
function listedBotOnHost<B extends ListedBotRef>(
  bots: readonly B[],
  hostId: string,
  id: string
): B | undefined {
  let index = hostKeyIndexes.get(bots)
  if (!index) {
    const positions = new Map<string, number>()
    bots.forEach((bot, at) => {
      const key = botHostKey(bot.hostId, bot.id)
      if (!positions.has(key)) {
        positions.set(key, at)
      }
    })
    index = positions
    hostKeyIndexes.set(bots, index)
  }
  const at = index.get(botHostKey(hostId, id))
  return at === undefined ? undefined : bots[at]
}

/** The group's members on its own host, in the room's order. */
export function botGroupHostMemberBots<B extends ListedBotRef>(
  group: Pick<BotGroup, 'members'> & { hostId?: string },
  bots: readonly B[]
): B[] {
  const hostId = canonicalExecutionHostId(group.hostId) ?? LOCAL_EXECUTION_HOST_ID
  return group.members.flatMap((member) => listedBotOnHost(bots, hostId, member.botId) ?? [])
}

/** Every member with the host-qualified identity saved by the group. */
export function botGroupMemberBotEntries<B extends ListedBotRef>(
  group: Pick<BotGroup, 'members' | 'remoteMembers'> & { hostId?: string },
  bots: readonly B[]
): BotGroupMemberBot<B>[] {
  const hostId = canonicalExecutionHostId(group.hostId) ?? LOCAL_EXECUTION_HOST_ID
  const local = group.members.flatMap((member) => {
    const bot = listedBotOnHost(bots, hostId, member.botId)
    return bot
      ? [{ bot, ref: { hostId, id: member.botId } satisfies BotGroupMemberBot['ref'] }]
      : []
  })
  const here = hostId === LOCAL_EXECUTION_HOST_ID
  const remote = (group.remoteMembers ?? []).map((member) => ({
    bot: resolveRemoteMemberInCatalog(group, member, bots) ?? savedRemoteMemberBot(member, here),
    ref: {
      hostId: toRuntimeExecutionHostId(member.environmentId),
      id: member.botId
    }
  }))
  return [...local, ...remote]
}

/** The listed bot a saved remote member names. `environmentId` is the group's computer's own pairing, so
 *  any other viewer matches by bot id alone, its own bot first; the saved Home Chat id goes stale. */
export function resolveRemoteMemberInCatalog<B extends ListedBotRef>(
  group: { hostId?: string },
  member: Pick<BotGroupRemoteMember, 'environmentId' | 'botId'>,
  bots: readonly B[]
): B | undefined {
  const groupHostId = group.hostId ?? LOCAL_EXECUTION_HOST_ID
  if (groupHostId === LOCAL_EXECUTION_HOST_ID) {
    return listedBotOnHost(bots, toRuntimeExecutionHostId(member.environmentId), member.botId)
  }
  let match: B | undefined
  for (const bot of bots) {
    if (bot.id !== member.botId) {
      continue
    }
    const botHostId = bot.hostId ?? LOCAL_EXECUTION_HOST_ID
    if (botHostId === LOCAL_EXECUTION_HOST_ID) {
      return bot
    }
    if (botHostId !== groupHostId) {
      match ??= bot
    }
  }
  return match
}

/** Every member's bot: the group's own host's first, then paired computers' ones, each matched by host
 *  and id; a paired computer's member its listing lacks (offline, unpaired) is drawn as the room saved it. */
export function botGroupMemberBots<B extends ListedBotRef>(
  group: Pick<BotGroup, 'members' | 'remoteMembers'> & { hostId?: string },
  bots: readonly B[]
): (B | Bot)[] {
  return botGroupMemberBotEntries(group, bots).map(({ bot }) => bot)
}

type LookedBot = ListedBotRef & Pick<Bot, 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'>

// An unrelated room or bot update must not redraw every row of a renamed bot.
const drawnRows = new WeakMap<BotGroupRoomRow, BotGroupRoomRow>()
const drawnTurns = new WeakMap<BotGroupTurn, BotGroupTurn>()
const drawnLists = new WeakMap<readonly BotGroupRoomRow[], BotGroupRoomRow[]>()

function reuseDrawn<T extends object>(drawn: WeakMap<T, T>, saved: T, next: T): T {
  const last = drawn.get(saved)
  if (last && structuralValuesEqual(last, next)) {
    return last
  }
  drawn.set(saved, next)
  return next
}

/** A room's rows under each bot's current name and picture. A bot its host no longer lists keeps the
 *  ones saved with the row, and a row with nothing to change stays the same object, as does the list. */
export function withCurrentBotGroupLooks(
  rows: BotGroupRoomRow[],
  hostId: string | undefined,
  bots: readonly LookedBot[]
): BotGroupRoomRow[] {
  const listed = (id: string) => listedBotOnHost(bots, hostId ?? LOCAL_EXECUTION_HOST_ID, id)
  const named = <T extends { id: string; name: string }>(who: T): T => {
    const name = listed(who.id)?.name ?? who.name
    return name === who.name ? who : { ...who, name }
  }
  const next = rows.map((row) => {
    let changed = false
    const kept = <T>(before: T, after: T): T => {
      changed ||= before !== after
      return after
    }
    const current: BotGroupRoomRow = {
      ...row,
      author: row.author.kind === 'bot' ? kept(row.author, named(row.author)) : row.author,
      ...(row.requester ? { requester: kept(row.requester, named(row.requester)) } : {}),
      ...(row.answeredBy ? { answeredBy: kept(row.answeredBy, named(row.answeredBy)) } : {}),
      ...(row.question?.from
        ? { question: { ...row.question, from: kept(row.question.from, named(row.question.from)) } }
        : {}),
      turns: row.turns.map((turn) => kept(turn, withCurrentLook(turn, listed(turn.botId))))
    }
    return changed ? reuseDrawn(drawnRows, row, current) : row
  })
  const last = drawnLists.get(rows) ?? rows
  if (next.every((row, index) => row === last[index])) {
    return last
  }
  drawnLists.set(rows, next)
  return next
}

function withCurrentLook(turn: BotGroupTurn, bot: LookedBot | undefined): BotGroupTurn {
  if (
    !bot ||
    (turn.botName === bot.name &&
      turn.avatar === bot.avatar &&
      (turn.avatarColor ?? null) === (bot.avatarColor ?? null) &&
      (turn.avatarOutfit ?? null) === (bot.avatarOutfit ?? null))
  ) {
    return turn
  }
  const { name: botName, avatar, avatarColor, avatarOutfit } = bot
  return reuseDrawn(drawnTurns, turn, { ...turn, botName, avatar, avatarColor, avatarOutfit })
}
