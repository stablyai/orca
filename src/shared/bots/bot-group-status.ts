import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../agent-status/contracts/agent-status-freshness'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  type WorktreeStatus
} from '../worktree/row-display/worktree-status-rollup'
import type { BotGroup, BotGroupMember } from './bot-group-schema'
import { botGroupRoomMembers } from './bot-group'
import { chatPaneKey } from '../agent-session/view/chat-pane-address'

export type BotGroupDot = Extract<WorktreeStatus, 'permission' | 'working'> | null
export type BotGroupRoomStatus = 'permission' | 'working' | 'unread' | 'idle'
type MemberStatus = Parameters<typeof applyAgentPaneActivityFlags>[1]

/** A single room's current members: Main's (`roomId === group.id`) or one thread's. */
export function botGroupRoomMembersOf(
  group: Pick<BotGroup, 'id' | 'members' | 'threads'>,
  roomId: string
): BotGroupMember[] {
  if (roomId === group.id) {
    return group.members
  }
  return group.threads?.find((thread) => thread.id === roomId)?.members ?? []
}

/** Combine a room's live agent dot with unread state: permission > working > unread > idle. */
export function resolveBotGroupRoomStatus(live: BotGroupDot, unread: boolean): BotGroupRoomStatus {
  if (live === 'permission') {
    return 'permission'
  }
  if (live === 'working') {
    return 'working'
  }
  return unread ? 'unread' : 'idle'
}

/** Per-room status scoped strictly to that room's members, with unread below live states. */
export function botGroupRoomStatus(
  group: Pick<BotGroup, 'id' | 'members' | 'threads'>,
  roomId: string,
  statusByPaneKey: Pick<ReadonlyMap<string, AgentStatusEntry>, 'get'>,
  now: number,
  unread: boolean
): BotGroupRoomStatus {
  const members = botGroupRoomMembersOf(group, roomId)
  return resolveBotGroupRoomStatus(botGroupStatus({ members }, statusByPaneKey, now), unread)
}

/** Per-room status from any live-status reader, scoped strictly to that room's members. */
export function botGroupRoomStatusOf(
  group: Pick<BotGroup, 'id' | 'members' | 'threads'>,
  roomId: string,
  statusOf: (paneKey: string) => MemberStatus | undefined,
  unread: boolean
): BotGroupRoomStatus {
  const members = botGroupRoomMembersOf(group, roomId)
  return resolveBotGroupRoomStatus(botGroupStatusOf({ members }, statusOf), unread)
}

/** A group's dot from its members' sessions in every room it has, the original and each thread;
 *  their Homes and workspaces never count. */
export function botGroupStatus(
  group: Pick<BotGroup, 'members' | 'threads'>,
  statusByPaneKey: Pick<ReadonlyMap<string, AgentStatusEntry>, 'get'>,
  now: number
): BotGroupDot {
  return botGroupStatusOf(group, (paneKey) => {
    const entry = statusByPaneKey.get(paneKey)
    return entry && isAgentStatusFresh(entry, now) ? entry : undefined
  })
}

/** The same dot from any reader's live member statuses; a phone reads them off the host's rows. */
export function botGroupStatusOf(
  group: Pick<BotGroup, 'members' | 'threads'>,
  statusOf: (paneKey: string) => MemberStatus | undefined
): BotGroupDot {
  const flags = createAgentPaneActivityFlags()
  for (const { sessionId } of botGroupRoomMembers(group).flat()) {
    const entry = statusOf(chatPaneKey(sessionId))
    if (entry) {
      applyAgentPaneActivityFlags(flags, entry)
    }
  }
  // Needs-you beats any member's live work; the sidebar ranking puts unconfirmed below working.
  if (flags.hasPermission || flags.hasFailed || flags.hasUnconfirmed) {
    return 'permission'
  }
  return flags.hasLiveWorking || flags.hasLiveMonitoring ? 'working' : null
}
