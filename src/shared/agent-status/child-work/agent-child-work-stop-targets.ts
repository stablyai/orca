// UI, command admission and host Stop resolution share the same child records and targeting rules.

import { isAgentChildWork, isLiveChildWork } from './agent-status-child-work-liveness'
import type {
  AgentChildWorkInvocationFence,
  AgentChildWorkOutcome
} from './agent-status-child-work'
import type { AgentChildWorkEvidence } from './agent-status-child-work-evidence'
import type { AgentChildWorkView } from './agent-status-child-work-view'

/** Which stop controls a provider honours. Provider capability, not a fact about any one task. */
export type AgentSessionBackgroundTaskStops = {
  /** A stop can name one task. */
  supportsTaskStop: boolean
  /** An untargeted "stop everything" exists. */
  supportsStopAll: boolean
  /** Interrupting a turn leaves running background tasks alone. */
  turnStopSparesTasks?: boolean
}

/** Offer targeted Stop only for live, stoppable children with provider IDs; admission uses the same rule. */
export function agentChildWorkViewOffersStop(view: AgentChildWorkView): boolean {
  return view.membership !== 'settled' && view.stoppable && view.providerId !== undefined
}

export type ReviewedCommand = {
  runtimeFence: number
  childWorkId: string
  invocation: AgentChildWorkInvocationFence
}

/** Target taskId, or all children offered targeted Stop when no taskId is given. */
export function agentChildWorkStopTargets(
  views: readonly AgentChildWorkView[] | undefined,
  taskId?: string,
  reviewed?: ReviewedCommand
): (AgentChildWorkView & { providerId: string })[] {
  const targets = (views ?? []).flatMap((view) =>
    agentChildWorkViewOffersStop(view) &&
    view.providerId !== undefined &&
    (taskId === undefined || view.providerId === taskId)
      ? [{ ...view, providerId: view.providerId }]
      : []
  )
  if (!reviewed) {
    return targets
  }
  // A provider can reuse a handle before the replacement reaches the reviewing client.
  const [target] = targets
  return taskId !== undefined &&
    targets.length === 1 &&
    target.kind === 'command' &&
    !target.parentChildWorkId &&
    !isAgentChildWork(target) &&
    isLiveChildWork(target) &&
    target.id === reviewed.childWorkId &&
    target.invocation.invocationId === reviewed.invocation.invocationId &&
    target.invocation.generation === reviewed.invocation.generation
    ? targets
    : []
}

/** Provider-accepted Stop; outcome describes the captured run when reported, including already finished runs. */
export type AgentChildWorkStopAcknowledgement = {
  taskId: string
  outcome?: AgentChildWorkOutcome
}

/** Bind acknowledgements to lifetimes captured before send so late replies cannot end a restarted run. */
export function agentChildWorkStopEvidence(
  targets: readonly (AgentChildWorkView & { providerId: string })[],
  acknowledged: readonly AgentChildWorkStopAcknowledgement[] | undefined,
  observedAt: number
): AgentChildWorkEvidence[] {
  return (acknowledged ?? []).flatMap((ack) => {
    const target = targets.find((view) => view.providerId === ack.taskId)
    return target
      ? [
          {
            type: 'stop-acknowledged' as const,
            observedAt,
            childWorkId: target.id,
            handleId: target.providerId,
            invocation: { ...target.invocation },
            ...(ack.outcome !== undefined ? { outcome: ack.outcome } : {})
          }
        ]
      : []
  })
}
