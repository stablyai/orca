import type { AgentStatusPayload } from '../contracts/agent-status-types'
import { agentBackgroundWait } from './agent-background-wait'
import { isAgentStatusHeldOpenByChildWork } from './agent-lead-status-fold'

export type VisibleStatusShape = Pick<
  AgentStatusPayload,
  'state' | 'workingMode' | 'mainAgent' | 'backgroundCommands'
>

/** Whether two status payloads present the same visible activity state to readers. */
export function sameVisibleAgentStatus(
  previous: VisibleStatusShape,
  next: VisibleStatusShape
): boolean {
  return (
    previous.state === next.state &&
    previous.workingMode === next.workingMode &&
    Boolean(agentBackgroundWait(previous)) === Boolean(agentBackgroundWait(next))
  )
}

/** Host-local timestamp when the current visible activity state began. Stays monotonic across
 *  live visible-state transitions so approval resumes and child-held handoffs do not backdate. */
export function resolveVisibleStateStartedAt(input: {
  previous?: {
    payload: VisibleStatusShape
    stateStartedAt: number
    visibleStateStartedAt?: number
    connectionId?: string | null
  }
  next: VisibleStatusShape
  stateStartedAt: number
  transitionAt: number
  forceReset?: boolean
}): number {
  const { previous, next, stateStartedAt, transitionAt, forceReset } = input
  if (!previous) {
    return stateStartedAt
  }
  const legacyBackgroundSince =
    previous.connectionId === undefined || previous.connectionId === null
      ? agentBackgroundWait(previous.payload)?.since
      : undefined
  const previousStartedAt =
    previous.visibleStateStartedAt ??
    (typeof legacyBackgroundSince === 'number' &&
    Number.isFinite(legacyBackgroundSince) &&
    legacyBackgroundSince > 0
      ? legacyBackgroundSince
      : undefined) ??
    previous.stateStartedAt
  if (
    !forceReset &&
    sameVisibleAgentStatus(previous.payload, next) &&
    previous.stateStartedAt === stateStartedAt
  ) {
    return previousStartedAt
  }
  const staysOrExitsChildHold =
    isAgentStatusHeldOpenByChildWork(previous.payload) &&
    (next.state === 'done' || isAgentStatusHeldOpenByChildWork(next))
  if (!forceReset && !staysOrExitsChildHold && stateStartedAt > previousStartedAt) {
    return stateStartedAt
  }
  return Math.max(transitionAt, previousStartedAt)
}
