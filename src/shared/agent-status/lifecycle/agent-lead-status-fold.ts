import type { AgentChildWorkLiveness } from '../child-work/agent-status-child-work-liveness'
import type { AgentMainAgentStatus } from './main-agent-status'
import type { AgentStatusState, AgentType, AgentWorkingMode } from '../contracts/agent-status-types'

export type AgentLeadStatusFoldInput = {
  /** Lead state wins except human-waiting children outrank working. */
  leadState: AgentStatusState
  childWorkLiveness: AgentChildWorkLiveness
}

export type AgentLeadStatusResolution = {
  stateName: AgentStatusState
  workingMode?: AgentWorkingMode
}

/** Legacy interrupted means user cancellation only; it is never a display-fold input. */
export function mainAgentTurnInterrupted(
  record: Pick<AgentMainAgentStatus, 'outcome'> | undefined
): boolean {
  return record?.outcome === 'cancellation'
}

/** Share child-wait/live-work/monitoring policy across lanes. Lead verdicts never retire surviving shells or subagents; only their own end or session death does. */
export function foldAgentLeadStatus(input: AgentLeadStatusFoldInput): AgentLeadStatusResolution {
  // Keep the lead's own waiting/blocked vocabulary before considering child waits.
  if (input.leadState === 'waiting' || input.leadState === 'blocked') {
    return { stateName: input.leadState }
  }
  if (input.childWorkLiveness === 'waiting') {
    return { stateName: 'waiting' }
  }
  if (input.leadState !== 'done') {
    return { stateName: input.leadState }
  }
  if (input.childWorkLiveness === 'working') {
    return { stateName: 'working' }
  }
  if (input.childWorkLiveness === 'monitoring') {
    return { stateName: 'working', workingMode: 'monitoring' }
  }
  return { stateName: 'done' }
}

/** A turn held open by live work still counts as finished when it failed, or when only monitoring holds a turn the user started; agent work holds it until the row reaches done, and a turn the agent started itself stays held by a monitor that will wake it again. */
export function heldTurnCountsAsFinished(
  resolution: AgentLeadStatusResolution,
  outcome: AgentMainAgentStatus['outcome'],
  selfStarted: boolean
): boolean {
  return outcome === 'failure' || (resolution.workingMode === 'monitoring' && !selfStarted)
}

/** Derive child-held status from lead and combined states; storing it could contradict either fact. */
export function isAgentStatusHeldOpenByChildWork(row: {
  state: AgentStatusState
  mainAgent?: Pick<AgentMainAgentStatus, 'state'>
}): boolean {
  return row.mainAgent?.state === 'done' && row.state !== 'done'
}

/** The lead ended its turn and only background shells (no agent work) keep the row working, with no task wake-up owed: it takes input again. */
export function isLeadDoneUnderMonitoring(row: {
  state?: AgentStatusState
  workingMode?: AgentWorkingMode
  mainAgent?: Pick<AgentMainAgentStatus, 'state'>
  claudeTaskWakeupPending?: string
}): boolean {
  return (
    row.state === 'working' &&
    row.workingMode === 'monitoring' &&
    row.mainAgent?.state === 'done' &&
    row.claudeTaskWakeupPending === undefined
  )
}

/** A Claude hold whose host watches the background shell end, on that host or mirrored from it. */
export function isWatchedClaudeHold(row: {
  state?: AgentStatusState
  agentType?: AgentType | null
  workingMode?: AgentWorkingMode
  mainAgent?: Pick<AgentMainAgentStatus, 'state' | 'shellEndWatched'>
}): boolean {
  return (
    row.agentType === 'claude' &&
    row.mainAgent?.shellEndWatched === true &&
    isLeadDoneUnderMonitoring(row)
  )
}

/** Silence is expected, not staleness: Claude sends no hook while it waits, and its host watches for that shell's end. A mirrored row still ages, since its host can go away. */
export function isClaudeLeadAwaitingWatchedShell(row: {
  state?: AgentStatusState
  agentType?: AgentType | null
  workingMode?: AgentWorkingMode
  mainAgent?: Pick<AgentMainAgentStatus, 'state' | 'shellEndWatched'>
  restoredUnconfirmed?: boolean
  mirroredEvidenceReceivedAt?: number
}): boolean {
  return (
    row.restoredUnconfirmed !== true &&
    row.mirroredEvidenceReceivedAt === undefined &&
    isWatchedClaudeHold(row)
  )
}

/** Accrue working time except watch loops; waits accrue none. Read combined state for older hosts. Monitoring stays live for lifecycle gates despite accruing no time. */
export function isAgentTimeAccruing(row: {
  state: AgentStatusState
  workingMode?: AgentWorkingMode
}): boolean {
  return row.state === 'working' && row.workingMode !== 'monitoring'
}

/** Same lead state retains its start clock; a changed state starts now unless the caller supplies a known restored/journal time. */
export function continueMainAgentStatus(
  previous: Pick<AgentMainAgentStatus, 'state' | 'stateStartedAt'> | undefined,
  next: {
    state: AgentStatusState
    outcome?: AgentMainAgentStatus['outcome']
    failure?: AgentMainAgentStatus['failure']
    stopping?: true
    retrying?: AgentMainAgentStatus['retrying']
    stateStartedAt?: number
  },
  now: number
): AgentMainAgentStatus {
  const stateStartedAt =
    next.stateStartedAt ??
    (previous && previous.state === next.state ? previous.stateStartedAt : now)
  return {
    state: next.state,
    ...(next.state === 'done' && next.outcome ? { outcome: next.outcome } : {}),
    ...(next.state === 'done' && next.outcome === 'failure' && next.failure
      ? { failure: next.failure }
      : {}),
    ...(next.state === 'working' && next.stopping ? { stopping: true as const } : {}),
    ...(next.state === 'working' && next.retrying ? { retrying: next.retrying } : {}),
    stateStartedAt
  }
}
