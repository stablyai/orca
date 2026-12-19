import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../agent-status/contracts/agent-status-freshness'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../worktree/row-display/worktree-status-rollup'
import type { BotGroup } from './bot-group-schema'
import { botGroupRoomMembers } from './bot-group'
import { readersWorktreeStatus, type BotOthersWorkScope } from './bot-others-work'
import type { BotRowLineChat } from './bot-row-line'
import { rankBotHomeStatus } from './bot-row-status'
import { chatPaneKey } from '../agent-session/view/chat-pane-address'

type BotGroupDot = Extract<WorktreeStatus, 'permission' | 'working'> | null
type MemberStatus = Parameters<typeof applyAgentPaneActivityFlags>[1]
type HomeStatusEntry = Pick<
  AgentStatusEntry,
  | 'paneKey'
  | 'state'
  | 'workingMode'
  | 'interrupted'
  | 'mainAgent'
  | 'sessionBoundary'
  | 'updatedAt'
  | 'evidenceObservedAt'
  | 'mirroredEvidenceReceivedAt'
  | 'restoredUnconfirmed'
  | 'structuredHostOwned'
>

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

/** One bot's group-room and thread-room member chats, titled with each room's name. */
export function botGroupMemberChats(
  botId: string,
  groups: readonly Pick<BotGroup, 'id' | 'name' | 'members' | 'threads'>[]
): BotRowLineChat[] {
  const seen = new Set<string>()
  const chats: BotRowLineChat[] = []
  for (const group of groups) {
    const rooms = [
      { title: group.name, members: group.members },
      ...(group.threads ?? []).map((thread) => ({
        title: thread.title || group.name,
        members: thread.members
      }))
    ]
    for (const room of rooms) {
      for (const member of room.members) {
        if (member.botId !== botId) {
          continue
        }
        const paneKey = chatPaneKey(member.sessionId)
        if (seen.has(paneKey)) {
          continue
        }
        seen.add(paneKey)
        chats.push({ paneKey, title: room.title })
      }
    }
  }
  return chats
}

/** Fresh, non-boundary activity flags across one bot's group-room member sessions; null when none apply. */
export function botGroupMemberActivityFlags(
  botId: string,
  groups: readonly Pick<BotGroup, 'members' | 'threads'>[],
  statusByPaneKey: Pick<ReadonlyMap<string, AgentStatusEntry>, 'get'>,
  now: number
): AgentPaneActivityFlags | null {
  let flags: AgentPaneActivityFlags | null = null
  for (const group of groups) {
    for (const { botId: memberBotId, sessionId } of botGroupRoomMembers(group).flat()) {
      if (memberBotId !== botId) {
        continue
      }
      const entry = statusByPaneKey.get(chatPaneKey(sessionId))
      if (!entry || entry.sessionBoundary || !isAgentStatusFresh(entry, now)) {
        continue
      }
      flags ??= createAgentPaneActivityFlags()
      applyAgentPaneActivityFlags(flags, entry)
    }
  }
  return flags
}

/** Overlay a bot's fresh group-room member statuses onto its home status without letting a failed
 *  turn become needs-you or hide live work. */
export function rankBotHomeStatusWithGroupEntries(input: {
  localEntries: readonly HomeStatusEntry[]
  groupEntries: readonly HomeStatusEntry[]
  scope: BotOthersWorkScope
  titleStatus: WorktreeStatus
  baseStatus: WorktreeStatus
  now: number
}): WorktreeStatus {
  const { localEntries, groupEntries, scope, titleStatus, baseStatus, now } = input
  const localKeys = new Set(localEntries.map((entry) => entry.paneKey))
  const activeGroupEntries = groupEntries.filter(
    (entry) =>
      !localKeys.has(entry.paneKey) &&
      !entry.sessionBoundary &&
      !scope.hasPane(entry.paneKey) &&
      isAgentStatusFresh(entry, now)
  )
  if (activeGroupEntries.length === 0) {
    return readersWorktreeStatus(localEntries, scope, titleStatus) ?? baseStatus
  }
  const flags = createAgentPaneActivityFlags()
  for (const entry of localEntries) {
    if (!entry.sessionBoundary && !scope.hasPane(entry.paneKey) && isAgentStatusFresh(entry, now)) {
      applyAgentPaneActivityFlags(flags, entry)
    }
  }
  for (const entry of activeGroupEntries) {
    applyAgentPaneActivityFlags(flags, entry)
  }
  return rankBotHomeStatus(titleStatus, flags)
}
