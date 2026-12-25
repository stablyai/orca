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
  /** A schedule lives with this process and is not among the reviewable commands. */
  hasLiveSchedule?: boolean
  /** Only providers that can retire this chat independently opt in, for this acquisition. */
  switchGeneration?: string
}

/** Offer targeted Stop only for live, stoppable children with provider IDs; admission uses the same rule. */
export function agentChildWorkViewOffersStop(view: AgentChildWorkView): boolean {
  return view.membership !== 'settled' && view.stoppable && view.providerId !== undefined
}

export type ReviewedCommand = {
  childWorkId: string
  invocation: AgentChildWorkInvocationFence
}

export const MAX_SWITCH_COMMANDS = 128

/** An explicit decision to retire the source runtime for one unchanged queued message. */
export type ReviewedSwitch = {
  runtimeFence: number
  sourceGeneration: string
  messageId: string
  bodyFingerprint: string
  targetAgent: string
  commands: (ReviewedCommand & { providerId: string })[]
}

/** Target taskId, or all children offered targeted Stop when no taskId is given. */
export function agentChildWorkStopTargets(
  views: readonly AgentChildWorkView[] | undefined,
  taskId?: string
): (AgentChildWorkView & { providerId: string })[] {
  return (views ?? []).flatMap((view) =>
    agentChildWorkViewOffersStop(view) &&
    view.providerId !== undefined &&
    (taskId === undefined || view.providerId === taskId)
      ? [{ ...view, providerId: view.providerId }]
      : []
  )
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

/** The confirmation covers the complete set of named, top-level live commands. */
export function switchCommandRoster(views: readonly AgentChildWorkView[] | undefined) {
  const commands: {
    childWorkId: string
    providerId: string
    label: string
    invocation: AgentChildWorkInvocationFence
  }[] = []
  const ids = new Set<string>()
  for (const child of views ?? []) {
    if (!isLiveChildWork(child)) {
      continue
    }
    const { providerId, invocation } = child
    const label = child.description?.trim() || child.name?.trim()
    if (
      child.kind !== 'command' ||
      isAgentChildWork(child) ||
      child.parentChildWorkId ||
      !agentChildWorkViewOffersStop(child) ||
      !providerId ||
      !label ||
      ids.has(providerId)
    ) {
      return null
    }
    ids.add(providerId)
    commands.push({ childWorkId: child.id, providerId, label, invocation })
  }
  return commands.length ? commands : null
}
