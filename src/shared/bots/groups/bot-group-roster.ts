import { parseBotAvatar } from '../../bot-avatar'
import type { Bot } from '../../bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { BotGroup, BotGroupRemoteMember } from '../bot-group-schema'
import { botHostKey } from '../hosts/bot-host-key'

type ListedBotRef = { id: string; hostId?: string }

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
  const hostId = group.hostId ?? LOCAL_EXECUTION_HOST_ID
  return group.members.flatMap((member) => listedBotOnHost(bots, hostId, member.botId) ?? [])
}

/** Every member's bot: the group's own host's first, then paired computers' ones, each matched by host
 *  and id; a paired computer's member its listing lacks (offline, unpaired) is drawn as the room saved it. */
export function botGroupMemberBots<B extends ListedBotRef>(
  group: Pick<BotGroup, 'members' | 'remoteMembers'> & { hostId?: string },
  bots: readonly B[]
): (B | Bot)[] {
  const remote = group.remoteMembers ?? []
  if (remote.length === 0) {
    return botGroupHostMemberBots(group, bots)
  }
  // Environment ids are the room's computer's own; only a room here names this computer's pairings.
  const here = (group.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
  return [
    ...botGroupHostMemberBots(group, bots),
    ...remote.map((member) => {
      const listed = here
        ? listedBotOnHost(bots, toRuntimeExecutionHostId(member.environmentId), member.botId)
        : undefined
      return listed ?? savedRemoteMemberBot(member, here)
    })
  ]
}
