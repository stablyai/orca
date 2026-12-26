import type { AgentSessionAttentionEdge } from '../../agent-session/view/agent-session-attention'
import { detectAgentStatusFromTitle } from '../../agent-status/title/agent-title-status'
import type {
  AgentStatusOrchestrationContext,
  AgentStatusState
} from '../../agent-status/contracts/agent-status-types'

type ReadOrchestration = () => AgentStatusOrchestrationContext | undefined

/** A context with no parent (a coordinator's self-dispatch) is the person's own agent. */
export function reportsToCoordinator(
  orchestration: AgentStatusOrchestrationContext | undefined
): boolean {
  return Boolean(orchestration?.parentPaneKey || orchestration?.parentTerminalHandle)
}

/** A dispatched worker's finished turn is news for the agent it reports to; only a stop that needs the person (a prompt) reaches them. */
export function isCoordinatorOnlyNews(
  agentState: AgentStatusState | undefined,
  readOrchestration: ReadOrchestration
): boolean {
  return agentState === 'done' && reportsToCoordinator(readOrchestration())
}

/** The same rule for a chat edge: a failed turn that leaves a prompt waiting still needs the person. */
export function isCoordinatorOnlyChatNews(
  edge: AgentSessionAttentionEdge,
  agentState: AgentStatusState,
  readOrchestration: ReadOrchestration
): boolean {
  const leavesPrompt = edge.type === 'completion' && edge.completion.awaitingUser === true
  if (leavesPrompt || agentState !== 'done') {
    return false
  }
  const orchestration = readOrchestration()
  const successfulCompletion = edge.type === 'completion' && edge.completion.outcome === 'success'
  return (
    reportsToCoordinator(orchestration) ||
    (successfulCompletion && orchestration?.workerOfClosedCoordinator === true)
  )
}

/** A title waiting for approval outranks the hook row's state, whatever the hooks last said. */
export function withApprovalTitle<State extends AgentStatusState | undefined>(
  agentState: State,
  title: string | null | undefined
): State | 'blocked' {
  return title && detectAgentStatusFromTitle(title) === 'permission' ? 'blocked' : agentState
}
