import { visibleWithOverflow } from '../../list-overflow'
import type { AgentDotState } from '../../agent-dot-state'
import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../../agent-status/contracts/agent-status-freshness'
import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'

/** Lines a bot shows before "Show N more". */
const BOT_ACTIVE_WORKSPACE_LINE_LIMIT = 8

/** The lines shown before "Show N more": the first few, plus the open one wherever it ranks. */
export function capBotWorkspaceLines<T>(
  workspaces: readonly T[],
  open: T | undefined
): { visible: T[]; hiddenCount: number } {
  return visibleWithOverflow(
    workspaces,
    BOT_ACTIVE_WORKSPACE_LINE_LIMIT,
    (workspace) => workspace === open
  )
}

/** A worker workspace's status as bot surfaces count it: it needs you only when one of its agents
 *  asks (blocked or waiting), the evidence Needs you lists; a terminal title's guess is not an ask. */
export function botWorkerWorkspaceStatus(
  status: WorktreeStatus,
  agentAsks: boolean
): WorktreeStatus {
  return status === 'permission' && !agentAsks ? 'active' : status
}

export type BotWorkspaceLiveCounts = { permission: number; working: number }

/** What a folded bot row shows: how many of its workspaces need you or are working. */
export function countLiveBotWorkspaces(statuses: Iterable<WorktreeStatus>): BotWorkspaceLiveCounts {
  const counts: BotWorkspaceLiveCounts = { permission: 0, working: 0 }
  for (const status of statuses) {
    if (status === 'permission') {
      counts.permission += 1
    } else if (status === 'working' || status === 'monitoring') {
      counts.working += 1
    }
  }
  return counts
}

/** Workspace ids a bot row counts as its workers: associated worktrees plus active workers that
 *  Activity places under the bot (a dispatched worker may have no lineage or owner stamp). */
export function botRowWorkerWorkspaceIds(
  workerWorkspaceIds: Iterable<string>,
  activityWorkerIds: Iterable<string>
): string[] {
  return [...new Set([...workerWorkspaceIds, ...activityWorkerIds])]
}

/** Own agent rows that may count in a mixed workspace, with the base reader's eligibility rules. */
export function botWorkerOwnEntryEligible(
  entry: Pick<
    AgentStatusEntry,
    | 'state'
    | 'updatedAt'
    | 'evidenceObservedAt'
    | 'mirroredEvidenceReceivedAt'
    | 'restoredUnconfirmed'
    | 'structuredHostOwned'
    | 'workingMode'
    | 'mainAgent'
    | 'paneKey'
    | 'paneSleep'
  >,
  now: number
): boolean {
  return !entry.restoredUnconfirmed && !entry.paneSleep && isAgentStatusFresh(entry, now)
}

/** Activity live rows count as permission while they wait on the owner, otherwise as working. */
export function botActivityWorkerStatus(dot: AgentDotState): WorktreeStatus {
  return dot === 'blocked' || dot === 'waiting' || dot === 'permission' ? 'permission' : 'working'
}

/** One Activity worker's count unit: a paired worker's raw id can match a local workspace id. */
export function botActivityWorkerKey(workspaceId: string, hostId?: string): string {
  return hostId ? `${hostId}\0${workspaceId}` : workspaceId
}

/** The raw workspace id behind a botActivityWorkerKey, for stop and workspace lookups. */
export function botActivityWorkerWorkspaceId(key: string): string {
  const separator = key.indexOf('\0')
  return separator === -1 ? key : key.slice(separator + 1)
}

/** The paired host environment behind a host-qualified Activity worker key. */
export function botActivityWorkerEnvironmentId(key: string): string | undefined {
  const separator = key.indexOf('\0')
  if (separator === -1) {
    return undefined
  }
  const hostId = key.slice(0, separator)
  return hostId.startsWith('runtime:') ? hostId.slice('runtime:'.length) : undefined
}

/** Drop paired Activity workers whose own host is disconnected; local and reachable hosts stay. */
export function filterBotActivityWorkersByDownHosts(
  statuses: ReadonlyMap<string, WorktreeStatus>,
  downEnvironmentIds: ReadonlySet<string>
): Map<string, WorktreeStatus> {
  const kept = new Map<string, WorktreeStatus>()
  for (const [key, status] of statuses) {
    const environmentId = botActivityWorkerEnvironmentId(key)
    if (environmentId === undefined || !downEnvironmentIds.has(environmentId)) {
      kept.set(key, status)
    }
  }
  return kept
}

/** Activity's live workers grouped by host and worktree; a waiting worker wins over a working one. */
export function botActivityWorkerStatuses(
  workers: readonly { workspaceId: string | null; hostId?: string; dot: AgentDotState }[]
): Map<string, WorktreeStatus> {
  const statuses = new Map<string, WorktreeStatus>()
  for (const worker of workers) {
    if (worker.workspaceId === null) {
      continue
    }
    const key = botActivityWorkerKey(worker.workspaceId, worker.hostId)
    if (statuses.get(key) === 'permission') {
      continue
    }
    statuses.set(key, botActivityWorkerStatus(worker.dot))
  }
  return statuses
}

export function isLiveBotWorkerStatus(status: WorktreeStatus | undefined): boolean {
  return status === 'working' || status === 'monitoring' || status === 'permission'
}

/** Workspace statuses with Activity filling in where the workspace has no live agent row; an
 *  Activity workspace missing from the map (its host is down) stays out. */
export function mergeBotWorkerStatuses(
  workspaceStatuses: ReadonlyMap<string, WorktreeStatus>,
  activityStatuses: ReadonlyMap<string, WorktreeStatus>
): Map<string, WorktreeStatus> {
  const merged = new Map(workspaceStatuses)
  for (const [workspaceId, activityStatus] of activityStatuses) {
    if (!workspaceStatuses.has(workspaceId) || isLiveBotWorkerStatus(merged.get(workspaceId))) {
      continue
    }
    merged.set(workspaceId, activityStatus)
  }
  return merged
}

/** A Home workspace's live agent row is counted by the row's agent rows, not again as a worker. */
export function dropLiveHomeWorkerStatus(
  statuses: ReadonlyMap<string, WorktreeStatus>,
  workspaceStatuses: ReadonlyMap<string, WorktreeStatus>,
  homeWorkspaceId: string | undefined
): Map<string, WorktreeStatus> {
  const next = new Map(statuses)
  if (
    homeWorkspaceId !== undefined &&
    isLiveBotWorkerStatus(workspaceStatuses.get(homeWorkspaceId))
  ) {
    next.delete(homeWorkspaceId)
  }
  return next
}

/** A folded bot's glyph: its most urgent live workspace's status, or none. A failure is news for the
 *  bot that started the worker, so only the worker's own line marks it. */
export function botFoldLiveStatus(counts: BotWorkspaceLiveCounts): 'permission' | 'working' | null {
  return (['permission', 'working'] as const).find((status) => counts[status] > 0) ?? null
}

/** The bot's dot: the busiest of the bot and its workspaces, needs you over working. */
export function rollUpBotStatus(
  own: WorktreeStatus,
  workspaces: readonly WorktreeStatus[]
): WorktreeStatus {
  const all = [own, ...workspaces]
  if (all.includes('permission')) {
    return 'permission'
  }
  return all.find((status) => status === 'working' || status === 'monitoring') ?? own
}

/** Agent kinds a bot worker line shows by logo before "+N". */
const BOT_WORKSPACE_LINE_AGENT_KINDS = 2
/** A worker line's logos overlap as a small stack: each logo's size, how far the next one starts, and the clear gap between them. */
export const BOT_WORKSPACE_LINE_LOGO = { size: 12, step: 8, gap: 1.5 } as const

/** A bot worker line's agents: a logo per kind, then "+N" for the agents of kinds left out. */
export type BotWorkspaceLineAgent = {
  /** Kinds by how many of its agents run them, first seen on a tie; unknown when none is identified. */
  agentTypes: string[]
  /** Its agents whose kind has no logo. */
  others: number
  /** One of those others is waiting on the owner. */
  othersNeedYou: boolean
}

type LineAgentInput = { agentType: string | null | undefined; subagent: boolean; state: string }

export const botLineAgentNeedsYou = (state: string): boolean =>
  state === 'blocked' || state === 'waiting'

const kindOf = (agent: Pick<LineAgentInput, 'agentType'>): string =>
  agent.agentType && agent.agentType !== 'unknown' ? agent.agentType : 'unknown'

// Logo placement depends only on kind. Only the remaining agents can change the +N indicator.
export function groupBotLineAgents<T extends Pick<LineAgentInput, 'agentType'>>(
  own: readonly T[]
): { agentTypes: string[]; others: T[] } | null {
  if (own.length === 0) {
    return null
  }
  const counts = new Map<string, number>()
  for (const agent of own) {
    const kind = kindOf(agent)
    if (kind !== 'unknown') {
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
    }
  }
  // Stable sort keeps first-seen order on a tie.
  const kinds = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!)
  const agentTypes = kinds.length > 0 ? kinds.slice(0, BOT_WORKSPACE_LINE_AGENT_KINDS) : ['unknown']
  const others = own.filter((agent) => !agentTypes.includes(kindOf(agent)))
  return { agentTypes, others }
}
