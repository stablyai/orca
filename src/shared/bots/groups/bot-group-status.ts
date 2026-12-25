import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../../agent-status/contracts/agent-status-freshness'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  type WorktreeStatus
} from '../../worktree/row-display/worktree-status-rollup'
import type { BotGroup } from '../bot-group-schema'
import { botGroupRoomMembers } from '../bot-group'
import { chatPaneKey } from '../../agent-session/view/chat-pane-address'

type BotGroupDot = Extract<WorktreeStatus, 'permission' | 'working'> | null
type MemberStatus = Parameters<typeof applyAgentPaneActivityFlags>[1]

/** Chat sessions that the members' own counts already include. */
export type BotGroupCountedSessions = {
  needsYou: ReadonlySet<string>
  working: ReadonlySet<string>
}

/** The live turns in every room of the group that the members' own counts miss: ones waiting on you
 *  and ones working, other people's left out. Unlike the dot, a turn that ended is neither. */
export function botGroupUncountedTurns(
  group: Pick<BotGroup, 'members' | 'threads'>,
  statusByPaneKey: Pick<ReadonlyMap<string, AgentStatusEntry>, 'get'>,
  now: number,
  othersPaneKeys: ReadonlySet<string>,
  counted: BotGroupCountedSessions
): { needsYou: number; working: number } {
  let needsYou = 0
  let working = 0
  for (const { sessionId } of botGroupRoomMembers(group).flat()) {
    const paneKey = chatPaneKey(sessionId)
    const entry = statusByPaneKey.get(paneKey)
    if (!entry || othersPaneKeys.has(paneKey) || !isAgentStatusFresh(entry, now)) {
      continue
    }
    if (entry.state === 'blocked' || entry.state === 'waiting') {
      needsYou += counted.needsYou.has(sessionId) ? 0 : 1
    } else if (entry.state === 'working') {
      working += counted.working.has(sessionId) ? 0 : 1
    }
  }
  return { needsYou, working }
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
