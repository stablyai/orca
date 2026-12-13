// An agent's work that is someone else's, as its host classes it for whoever reads (`bots.chats.own`
// `othersWork`), and the one place every status surface leaves it out: counts, spinners, attention,
// usage-limit marks and badges on the desktop and the phone. Lists and opening never read this, so
// both people still see and open all of it.
import type { BotActivity, BotSessionActivityRow } from './bot-activity-model'
import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../agent-status/contracts/agent-status-freshness'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  rankWorktreeStatus,
  type WorktreeStatus
} from '../worktree/row-display/worktree-status-rollup'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { workspaceKeyOfRow, type WorkspaceKey } from '../workspace/identity/workspace-scope'

/** A worker workspace by its key on the answering host; `environmentId` when a paired server of that
 *  host runs it. */
export type BotOthersWorkspace = { key: WorkspaceKey; environmentId?: string }

export type BotOthersWork = {
  /** Open chats (Homes included), by the chat ids its chats tree uses. */
  chatIds: string[]
  /** Those chats' panes and other people's worker chats' panes, as status rows key them. */
  paneKeys: string[]
  /** Live Dispatches, as Activity's worker rows name them. */
  dispatchIds: string[]
  workspaces: BotOthersWorkspace[]
  /** Automations homed with someone else, whose runs are theirs. */
  automationIds: string[]
}

/** The answer's shape, salvaged by each reader: absent from an older host, which leaves nothing out. */
export type BotOthersWorkByBot = Readonly<Record<string, BotOthersWork>>

/** What a reader asks of the work it counts. */
export type BotOthersWorkScope = {
  hasChat: (chatId: string) => boolean
  hasPane: (paneKey: string) => boolean
  hasDispatch: (dispatchId: string) => boolean
  hasAutomation: (automationId: string) => boolean
  /** `hostId` is the workspace's host as the reader sees it; `agentHostId` the agent's. */
  hasWorkspace: (
    id: string,
    hostId: ExecutionHostId | undefined,
    agentHostId: ExecutionHostId
  ) => boolean
}

const NOTHING: BotOthersWorkScope = {
  hasChat: () => false,
  hasPane: () => false,
  hasDispatch: () => false,
  hasAutomation: () => false,
  hasWorkspace: () => false
}

export function botOthersWorkScope(others: BotOthersWork | undefined): BotOthersWorkScope {
  if (!others) {
    return NOTHING
  }
  const chats = new Set(others.chatIds)
  const panes = new Set(others.paneKeys)
  const dispatches = new Set(others.dispatchIds)
  const automations = new Set(others.automationIds)
  const workspaces = new Set(others.workspaces.map(workspaceId))
  return {
    hasChat: (chatId) => chats.has(chatId),
    hasPane: (paneKey) => panes.has(paneKey),
    hasDispatch: (dispatchId) => dispatches.has(dispatchId),
    hasAutomation: (automationId) => automations.has(automationId),
    hasWorkspace: (id, hostId, agentHostId) => {
      const key = workspaceKeyOfRow(id)
      const host = hostId ?? agentHostId
      if (host === agentHostId) {
        return workspaces.has(workspaceId({ key }))
      }
      // A paired server of the agent's host is named only where that host is this computer.
      const server = agentHostId === LOCAL_EXECUTION_HOST_ID ? serverEnvironment(host) : null
      return server !== null && workspaces.has(workspaceId({ key, environmentId: server }))
    }
  }
}

function workspaceId(workspace: BotOthersWorkspace): string {
  return `${workspace.environmentId ?? ''}\n${workspace.key}`
}

function serverEnvironment(hostId: ExecutionHostId): string | null {
  return hostId.startsWith('runtime:') ? hostId.slice('runtime:'.length) : null
}

/** The workers among `workers` whose status the agent shows its reader: all but other people's. */
export function botStatusWorkers<W>(
  workers: readonly W[],
  placeOf: (worker: W) => { id: string; hostId: ExecutionHostId | undefined },
  agentHostId: ExecutionHostId,
  scope: BotOthersWorkScope
): readonly W[] {
  if (scope === NOTHING) {
    return workers
  }
  return workers.filter((worker) => {
    const { id, hostId } = placeOf(worker)
    return !scope.hasWorkspace(id, hostId, agentHostId)
  })
}

/** An Activity row that is someone else's work: a worker by its Dispatch or its workspace, a run by
 *  its automation or its chat, a thread by its chat. */
export function isOthersActivityRow(
  row: BotSessionActivityRow,
  scope: BotOthersWorkScope,
  agentHostId: ExecutionHostId
): boolean {
  switch (row.kind) {
    case 'worker':
      return (
        scope.hasDispatch(row.dispatchId) ||
        (row.paneKey !== null && scope.hasPane(row.paneKey)) ||
        (row.workspaceId !== null && scope.hasWorkspace(row.workspaceId, row.hostId, agentHostId))
      )
    case 'run':
      return (
        scope.hasAutomation(row.automationId) ||
        (row.sessionId !== null && scope.hasChat(row.sessionId))
      )
    case 'thread':
      return scope.hasChat(row.sessionId)
  }
}

/** Activity as its reader's status counts it: other people's live rows left out. */
export function scopeBotActivityForStatus<A extends Pick<BotActivity, 'workers' | 'inProgress'>>(
  activity: A,
  scope: BotOthersWorkScope,
  agentHostId: ExecutionHostId
): A {
  if (scope === NOTHING) {
    return activity
  }
  const mine = (row: BotSessionActivityRow) => !isOthersActivityRow(row, scope, agentHostId)
  return {
    ...activity,
    workers: activity.workers.filter(mine),
    inProgress: activity.inProgress.filter(mine)
  }
}

type ReadersWorktreeStatusEntry = Pick<
  AgentStatusEntry,
  | 'paneKey'
  | 'state'
  | 'workingMode'
  | 'interrupted'
  | 'mainAgent'
  | 'programStatus'
  | 'updatedAt'
  | 'evidenceObservedAt'
  | 'mirroredEvidenceReceivedAt'
  | 'restoredUnconfirmed'
  | 'structuredHostOwned'
>

/** A workspace's status from its reader's own fresh rows alone, ranked as the sidebar ranks a
 *  workspace's (`rankWorktreeStatus`) over its terminal titles' status; null while none of its
 *  fresh rows is someone else's, when the workspace's own status already is the reader's. */
export function readersWorktreeStatus(
  entries: readonly ReadersWorktreeStatusEntry[],
  scope: BotOthersWorkScope,
  titleStatus: WorktreeStatus,
  now = Date.now()
): WorktreeStatus | null {
  const freshEntries = entries.filter((entry) => isAgentStatusFresh(entry, now))
  if (!freshEntries.some((entry) => scope.hasPane(entry.paneKey))) {
    return null
  }
  const flags = createAgentPaneActivityFlags()
  for (const entry of freshEntries) {
    if (!scope.hasPane(entry.paneKey)) {
      applyAgentPaneActivityFlags(flags, entry)
    }
  }
  return rankWorktreeStatus(titleStatus, flags)
}
