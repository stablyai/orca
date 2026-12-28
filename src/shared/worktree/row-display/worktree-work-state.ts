// Pure worktree work-state projection: distinguishes completed worktrees (worker_done or linked Done item)
// from active/working, waiting, or parked/idle ones without breaking legacy `status` consumers.
import {
  hasUnsettledOrchestrationDispatch,
  type AgentStatusOrchestrationContext,
  type AgentStatusState
} from '../../agent-status/contracts/agent-status-types'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { isFolderWorkspaceInstanceId } from '../id'
import type { WorktreeStatus } from './worktree-status-rollup'

export type WorktreeWorkState = 'working' | 'waiting' | 'parked' | 'completed'

export type WorktreeCompletionReason = 'worker_done' | 'linked_item_done'

export type WorktreeWorkStateResolution = {
  workState: WorktreeWorkState
  completionReason?: WorktreeCompletionReason
}

/** Compact host-scoped durable lifecycle entry pushed to the sidebar so it agrees with `worktree.ps`. */
export type WorktreeDurableLifecycleEntry = {
  state: 'completed' | 'vetoed'
  completionReason?: WorktreeCompletionReason
  instanceId?: string
  createdAt?: number
}

export type WorktreeDurableLifecycleSnapshot = {
  entries: Record<string, WorktreeDurableLifecycleEntry>
  /** True when orchestration or bot-items DB failed to open/query on the host (fail closed). */
  unavailable?: boolean
}

export type WorktreeWorkStateAgent = {
  state: AgentStatusState
  dispatchStatus?: AgentStatusOrchestrationContext['dispatchStatus']
  interrupted?: boolean
}

export type WorktreeWorkStateInput = {
  worktreeId?: string
  status?: 'active' | 'working' | 'permission' | 'done' | 'inactive'
  sidebarStatus?: WorktreeStatus
  agents?: readonly WorktreeWorkStateAgent[]
  linkedPrState?: string | null
  isMainWorktree?: boolean
  workspaceKind?: 'git' | 'folder-workspace'
  botHome?: boolean
  hasUnsettledDispatch?: boolean
  latestDispatchStatus?: AgentStatusOrchestrationContext['dispatchStatus'] | null
  hasOpenLinkedItem?: boolean
  hasDoneLinkedItem?: boolean
  /** True when durable dispatch or bot-item evidence could not be read; withholds `completed`. */
  evidenceUnavailable?: boolean
}

/** PR states that still hold a worktree parked on CI/human review (`unknown` is uncached, fail closed). */
function isOpenOrUncachedPrState(state: string | null | undefined): boolean {
  if (!state) {
    return false
  }
  const normalized = state.trim().toLowerCase()
  return normalized === 'open' || normalized === 'draft' || normalized === 'unknown'
}

/**
 * Projects a worktree's additive work state (`working` | `waiting` | `parked` | `completed`).
 * Fails closed to `parked` whenever work may still be open, failed, interrupted, or on a main/folder/bot-home workspace.
 */
export function resolveWorktreeWorkState(
  input: WorktreeWorkStateInput
): WorktreeWorkStateResolution {
  const agents = input.agents ?? []
  const hasWaitingAgent = agents.some(
    (agent) => agent.state === 'blocked' || agent.state === 'waiting'
  )
  if (input.status === 'permission' || input.sidebarStatus === 'permission' || hasWaitingAgent) {
    return { workState: 'waiting' }
  }

  const hasWorkingAgent = agents.some((agent) => agent.state === 'working')
  const hasAgentUnsettledDispatch = agents.some((agent) =>
    hasUnsettledOrchestrationDispatch(
      agent.dispatchStatus !== undefined ? { dispatchStatus: agent.dispatchStatus } : undefined
    )
  )
  if (
    input.status === 'working' ||
    input.sidebarStatus === 'working' ||
    input.sidebarStatus === 'monitoring' ||
    hasWorkingAgent ||
    input.hasUnsettledDispatch === true ||
    hasAgentUnsettledDispatch
  ) {
    return { workState: 'working' }
  }

  if (input.evidenceUnavailable === true) {
    return { workState: 'parked' }
  }

  if (
    input.sidebarStatus === 'failed' ||
    input.sidebarStatus === 'interrupted' ||
    input.sidebarStatus === 'unconfirmed'
  ) {
    return { workState: 'parked' }
  }

  const hasFailedAgentDispatch = agents.some(
    (agent) => agent.dispatchStatus === 'failed' || agent.dispatchStatus === 'circuit_broken'
  )
  if (
    input.latestDispatchStatus === 'failed' ||
    input.latestDispatchStatus === 'circuit_broken' ||
    hasFailedAgentDispatch
  ) {
    return { workState: 'parked' }
  }

  if (input.isMainWorktree || input.workspaceKind === 'folder-workspace' || input.botHome) {
    return { workState: 'parked' }
  }
  if (input.worktreeId) {
    if (isFolderWorkspaceInstanceId(input.worktreeId)) {
      return { workState: 'parked' }
    }
    const scope = parseWorkspaceKey(input.worktreeId)
    if (scope && scope.type !== 'worktree') {
      return { workState: 'parked' }
    }
  }

  if (isOpenOrUncachedPrState(input.linkedPrState) || input.hasOpenLinkedItem === true) {
    return { workState: 'parked' }
  }

  const hasCompletedAgentDispatch = agents.some(
    (agent) => agent.state === 'done' && !agent.interrupted && agent.dispatchStatus === 'completed'
  )
  if (input.latestDispatchStatus === 'completed' || hasCompletedAgentDispatch) {
    return { workState: 'completed', completionReason: 'worker_done' }
  }

  if (input.hasDoneLinkedItem === true) {
    return { workState: 'completed', completionReason: 'linked_item_done' }
  }

  return { workState: 'parked' }
}
