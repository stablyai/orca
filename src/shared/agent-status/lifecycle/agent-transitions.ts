import type { AgentStatusState, ParsedAgentStatusPayload } from '../contracts/agent-status-types'
import type { ProgramStatusFacet } from '../../program-status/facet'
import { parseNativeChatApprovalEnvelope } from '../../native-chat/input/approvals/native-chat-approval-envelope'
import {
  agentTurnEndedOnPurpose,
  agentVerdictDisplayMark,
  type AgentMainAgentVerdictSource
} from './agent-main-agent-verdict'
import { detectAgentStatusFromTitle } from '../title/agent-title-status'

/** Share activity/news policy between the host transition detector and sidebar sort stamps. */

/** Wait out brief done→working milestones before announcing finishes; goal/mission agents report these. */
export const AGENT_DONE_QUIET_MS = 1_500

export function agentDoneQuietMs(row: Pick<ParsedAgentStatusPayload, 'mainAgent'>): number {
  return row.mainAgent?.limitSwitchRegistered ? 10_000 : AGENT_DONE_QUIET_MS
}

/** Wait out brief OSC 7501 blocked:auth spikes while agents such as agy refresh an expired token. */
export const AGENT_AUTH_BLOCK_QUIET_MS = 3_000

/** Wait out Claude permission requests that the user's own PermissionRequest hook answers. */
export const CLAUDE_PERMISSION_QUIET_MS = 1_000

type QuietAttentionStatusSource = {
  state: AgentStatusState
  stateStartedAt?: number
  agentType?: string
  interactivePrompt?: string
  programStatus?: ProgramStatusFacet | null
  permissionSettled?: true
}

export function isTransientAuthBlockStatus(
  row: QuietAttentionStatusSource | null | undefined
): boolean {
  return (
    row?.state === 'blocked' &&
    row.programStatus?.state === 'blocked' &&
    row.programStatus.kind === 'auth'
  )
}

/** How long a needs-input alert for `row` waits for the need to clear by itself; 0 alerts at once. */
export function attentionQuietMs(
  row: QuietAttentionStatusSource,
  holdsPermission: boolean
): number {
  if (isTransientAuthBlockStatus(row)) {
    return AGENT_AUTH_BLOCK_QUIET_MS
  }
  return holdsPermission && isClaudePermissionWait(row) ? CLAUDE_PERMISSION_QUIET_MS : 0
}

function isClaudePermissionWait(row: QuietAttentionStatusSource): boolean {
  return (
    row.agentType === 'claude' &&
    row.state === 'waiting' &&
    parseNativeChatApprovalEnvelope(row.interactivePrompt) !== null
  )
}

/** A second request joined the held one, so the pane may now queue dialogs no single answer clears. */
function joinsHeldPermission(
  latest: QuietAttentionStatusSource,
  pending: QuietAttentionStatusSource
): boolean {
  return (
    pending.state === 'waiting' &&
    latest.stateStartedAt === pending.stateStartedAt &&
    latest.interactivePrompt !== pending.interactivePrompt
  )
}

/** A pane that left a permission wait answered it only if its host says so: another agent's hook can move the row, and an older host or a lost row says nothing. */
export function claudePermissionStillAsks(
  waiting: QuietAttentionStatusSource,
  current: QuietAttentionStatusSource | null | undefined
): boolean {
  return isClaudePermissionWait(waiting) && current?.state !== 'done' && !current?.permissionSettled
}

// Excludes facet-first republishes (same stateStartedAt, cleared/non-blocked facet) before idle/working/clear commits.
function isNonAuthEscalation(
  latest: QuietAttentionStatusSource,
  pending: QuietAttentionStatusSource
): boolean {
  return (
    latest.state === 'waiting' ||
    (latest.state === 'blocked' &&
      (latest.programStatus
        ? latest.programStatus.state === 'blocked' && latest.programStatus.kind !== 'auth'
        : latest.stateStartedAt !== undefined &&
          pending.stateStartedAt !== undefined &&
          latest.stateStartedAt !== pending.stateStartedAt))
  )
}

export function createAttentionQuietGate<Row extends QuietAttentionStatusSource>({
  readCurrent,
  subscribe,
  setTimer = (run, ms) => {
    const id = setTimeout(run, ms)
    return { cancel: () => clearTimeout(id) }
  },
  deliver,
  onClear,
  onHostStop
}: {
  readCurrent?: () => Row | null | undefined
  subscribe?: (onChange: () => void) => () => void
  setTimer?: (run: () => void, ms: number) => { cancel: () => void }
  deliver: (row: Row) => void
  onClear?: () => void
  /** Opts into holding permission requests: a stopping host cannot run the timer, so a held one alerts then. */
  onHostStop?: (deliverNow: () => void) => () => void
}) {
  let timer: { cancel: () => void } | null = null
  let pending: Row | null = null
  let unsub: (() => void) | null = null
  let unsubHostStop: (() => void) | null = null
  let timerSeq = 0

  const reset = (): void => {
    timerSeq += 1
    timer?.cancel()
    unsub?.()
    unsubHostStop?.()
    timer = unsub = unsubHostStop = pending = null
  }

  const clear = (): void => {
    const wasActive = timer !== null || pending !== null || unsub !== null
    reset()
    if (wasActive) {
      onClear?.()
    }
  }

  const sync = (): void => {
    if (!pending || !readCurrent) {
      return
    }
    const current = readCurrent()
    if (current?.state === 'blocked' || current?.state === 'waiting') {
      submit(current)
      return
    }
    const held = pending
    clear()
    if (claudePermissionStillAsks(held, current)) {
      deliver(held)
    }
  }

  /** The pane moved on: an auth block is over, a held permission request only if it settled. */
  const leave = (): void => {
    if (pending?.state === 'waiting') {
      sync()
    } else {
      clear()
    }
  }

  const submit = (row: Row): void => {
    const quietMs = attentionQuietMs(row, onHostStop !== undefined)
    if (quietMs === 0 || (pending && joinsHeldPermission(row, pending))) {
      if (pending) {
        if (!isNonAuthEscalation(row, pending)) {
          return
        }
        clear()
      }
      deliver(row)
      return
    }
    if (pending && pending.stateStartedAt !== row.stateStartedAt) {
      reset()
    }
    pending = row
    if (timer) {
      return
    }
    const seq = ++timerSeq
    const settle = (): void => {
      if (seq !== timerSeq) {
        return
      }
      const latestPending = pending
      clear()
      const current = readCurrent?.()
      if (
        latestPending &&
        (!readCurrent ||
          current?.state === 'waiting' ||
          (current?.state === 'blocked' &&
            (!current.programStatus || current.programStatus.state === 'blocked')))
      ) {
        deliver(current ?? latestPending)
      } else if (latestPending && claudePermissionStillAsks(latestPending, current)) {
        deliver(latestPending)
      }
    }
    const handle = setTimer(settle, quietMs)
    if (seq === timerSeq) {
      timer = handle
      if (row.state === 'waiting') {
        unsubHostStop = onHostStop?.(settle) ?? null
      }
      if (subscribe) {
        unsub = subscribe(sync)
        sync()
      }
    }
  }

  return { submit, sync, leave, clear }
}

/** One agent pane's phase. A pane at rest has no agent turn to report. */
export type AgentPhase = 'needs-you' | 'done' | 'working' | 'rest'

/** Only errored means unsolicited failure/cutoff, never user Stop; approval resumes stay in the same turn and are not news. */
export type AgentTransition = 'prompt-submitted' | 'turn-finished' | 'errored' | 'needs-input'

/** A hook row's phase. A turn the user stopped is not news, so it rests. */
export function hookRowAgentPhase(row: AgentMainAgentVerdictSource): AgentPhase {
  switch (row.state) {
    case 'blocked':
    case 'waiting':
      return 'needs-you'
    case 'working':
      return 'working'
    case 'done':
      return agentTurnEndedOnPurpose(row) ? 'rest' : 'done'
  }
}

/** A hookless agent's phase from its terminal title, by the heuristic Smart's dots use. */
export function titleAgentPhase(title: string): AgentPhase {
  switch (detectAgentStatusFromTitle(title)) {
    case 'permission':
      return 'needs-you'
    case 'working':
      return 'working'
    case 'idle':
      return 'done'
    case null:
      return 'rest'
  }
}

/** A pane's phase after observing `observed`. Done only follows a turn. */
export function nextAgentPhase(previous: AgentPhase, observed: AgentPhase): AgentPhase {
  return observed === 'done' && previous === 'rest' ? 'rest' : observed
}

/** Phase changes alone cannot distinguish failure from finish; hookRowTransition uses verdicts. */
export function agentPhaseTransition(from: AgentPhase, to: AgentPhase): AgentTransition | null {
  if (from === to) {
    return null
  }
  switch (to) {
    case 'needs-you':
      return 'needs-input'
    case 'done':
      return 'turn-finished'
    case 'working':
      return from === 'needs-you' ? null : 'prompt-submitted'
    case 'rest':
      return null
  }
}

/** Session boundaries settle a pane without completing a turn: phase becomes done with no news. */
export function hookRowTransition(
  from: AgentPhase,
  to: AgentPhase,
  row: AgentMainAgentVerdictSource & { sessionBoundary?: boolean }
): AgentTransition | null {
  if (to === 'done' && row.sessionBoundary === true) {
    return null
  }
  const transition = agentPhaseTransition(from, to)
  return transition === 'turn-finished' && agentVerdictDisplayMark(row) === 'failed'
    ? 'errored'
    : transition
}
