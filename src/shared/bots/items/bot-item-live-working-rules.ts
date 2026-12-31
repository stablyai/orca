// Pure status predicates and host-qualified group seat selectors shared by live-working collection.
import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../../agent-status/contracts/agent-status-freshness'
import { isLeadDoneUnderMonitoring } from '../../agent-status/lifecycle/agent-lead-status-fold'
import { getToneForAutomationRunStatus } from '../../automation-last-run'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import { sessionWorkerIsWorking } from '../../orchestration-session-workers'
import type { BotGroup } from '../groups/bot-group'
import { botActivityRowWaitsOnOwner } from '../needs-you/bot-now'
import type { BotSessionActivityRow, BotWorkerRow } from '../work/bot-activity-model'

export type BotLiveSessionStatus = Pick<
  AgentStatusEntry,
  | 'state'
  | 'workingMode'
  | 'commandOnly'
  | 'prompt'
  | 'updatedAt'
  | 'evidenceObservedAt'
  | 'mirroredEvidenceReceivedAt'
  | 'stateStartedAt'
  | 'turnStartedAt'
  | 'agentType'
  | 'interrupted'
  | 'sessionBoundary'
  | 'restoredUnconfirmed'
  | 'structuredHostOwned'
  | 'mainAgent'
>

export type BotLiveGroupRoomSeat = {
  sessionId: string
  groupId: string
  groupHostId: ExecutionHostId
  groupFolderWorkspaceId: string
  threadId?: string
  roomLabel: string
}

type BotLiveGroupLike = Pick<
  BotGroup,
  'id' | 'name' | 'folderWorkspaceId' | 'members' | 'threads'
> & {
  hostId: ExecutionHostId
}

/** Collects one bot's main-room and thread seats in a group only when the bot lives on the group's host. */
export function botGroupMemberSeats<T extends BotLiveGroupLike>(
  group: T,
  bot: { id: string; hostId: ExecutionHostId },
  roomLabel: (group: T, threadId: string | undefined) => string
): BotLiveGroupRoomSeat[] {
  if (bot.hostId !== group.hostId) {
    return []
  }
  const seats: BotLiveGroupRoomSeat[] = []
  for (const member of group.members) {
    if (member.botId === bot.id) {
      seats.push({
        sessionId: member.sessionId,
        groupId: group.id,
        groupHostId: group.hostId,
        groupFolderWorkspaceId: group.folderWorkspaceId,
        roomLabel: roomLabel(group, undefined)
      })
    }
  }
  for (const thread of group.threads ?? []) {
    for (const member of thread.members) {
      if (member.botId === bot.id) {
        seats.push({
          sessionId: member.sessionId,
          groupId: group.id,
          groupHostId: group.hostId,
          groupFolderWorkspaceId: group.folderWorkspaceId,
          threadId: thread.id,
          roomLabel: roomLabel(group, thread.id)
        })
      }
    }
  }
  return seats
}

/** Collects all host-matching group room seats for one bot across a list of groups. */
export function botGroupsMemberSeats<T extends BotLiveGroupLike>(
  groups: readonly T[],
  bot: { id: string; hostId: ExecutionHostId },
  roomLabel: (group: T, threadId: string | undefined) => string
): BotLiveGroupRoomSeat[] {
  const seats: BotLiveGroupRoomSeat[] = []
  for (const group of groups) {
    if (group.hostId !== bot.hostId) {
      continue
    }
    seats.push(...botGroupMemberSeats(group, bot, roomLabel))
  }
  return seats
}

/** Returns group room seats whose group workspace is owned by another window and must read from the host status feed. */
export function movedBotGroupMemberSeats(
  seats: readonly BotLiveGroupRoomSeat[] | undefined,
  botHostId: ExecutionHostId,
  isWorkspaceOwnedHere: (folderWorkspaceId: string, hostId: ExecutionHostId) => boolean
): BotLiveGroupRoomSeat[] {
  if (!seats || seats.length === 0) {
    return []
  }
  return seats.filter(
    (seat) =>
      seat.groupHostId === botHostId &&
      !isWorkspaceOwnedHere(seat.groupFolderWorkspaceId, seat.groupHostId)
  )
}

/** True only when a renderer/feed session entry represents active foreground work (never waiting on
 *  owner, done, interrupted, background-only monitoring, command-only, or stale). */
export function isLiveWorkingAgentStatus(
  status: BotLiveSessionStatus | null | undefined,
  now: number
): boolean {
  if (!status || status.state !== 'working') {
    return false
  }
  if (
    status.sessionBoundary === true ||
    status.interrupted === true ||
    status.commandOnly === true
  ) {
    return false
  }
  if (!isAgentStatusFresh(status, now)) {
    return false
  }
  if (isLeadDoneUnderMonitoring(status)) {
    return false
  }
  const lead = status.mainAgent
  if (lead) {
    if (lead.state === 'blocked' || lead.state === 'waiting') {
      return false
    }
    if (lead.state === 'done' && (lead.outcome === 'failure' || lead.outcome === 'cancellation')) {
      return false
    }
  }
  return true
}

export function isLiveWorkingWorkerRow(
  row: BotWorkerRow,
  now: number,
  isLocalHost: boolean
): boolean {
  if (botActivityRowWaitsOnOwner(row.dot)) {
    return false
  }
  if (row.dot !== 'working' && row.dot !== 'monitoring') {
    return false
  }
  if (row.worker) {
    return sessionWorkerIsWorking(row.worker)
  }
  if (row.restoredUnconfirmed === true) {
    return false
  }
  if (isLocalHost && !row.hostId && row.evidenceObservedAt !== undefined) {
    const fresh = isAgentStatusFresh(
      {
        state: 'working',
        ...(row.dot === 'monitoring' ? { workingMode: 'monitoring' as const } : {}),
        ...(row.agentType !== undefined ? { agentType: row.agentType } : {}),
        ...(row.mainAgent !== undefined ? { mainAgent: row.mainAgent } : {}),
        updatedAt: row.evidenceObservedAt,
        evidenceObservedAt: row.evidenceObservedAt,
        restoredUnconfirmed: row.restoredUnconfirmed,
        structuredHostOwned: row.structuredHostOwned
      },
      now
    )
    if (!fresh) {
      return false
    }
  }
  if (
    row.dot === 'monitoring' &&
    isLeadDoneUnderMonitoring({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: row.mainAgent,
      claudeTaskWakeupPending: row.claudeTaskWakeupPending
    })
  ) {
    return false
  }
  const lead = row.mainAgent
  if (lead) {
    if (lead.state === 'blocked' || lead.state === 'waiting') {
      return false
    }
    if (lead.state === 'done' && (lead.outcome === 'failure' || lead.outcome === 'cancellation')) {
      return false
    }
  }
  return true
}

type BotRunActivityRow = Extract<BotSessionActivityRow, { kind: 'run' }>
type BotThreadActivityRow = Extract<BotSessionActivityRow, { kind: 'thread' }>

export function isLiveWorkingRunRow(row: BotRunActivityRow): boolean {
  if (getToneForAutomationRunStatus(row.status) !== 'running') {
    return false
  }
  if (row.dot === null) {
    return true
  }
  return !botActivityRowWaitsOnOwner(row.dot) && (row.dot === 'working' || row.dot === 'monitoring')
}

export function isLiveWorkingThreadRow(row: BotThreadActivityRow): boolean {
  return !botActivityRowWaitsOnOwner(row.dot) && (row.dot === 'working' || row.dot === 'monitoring')
}
