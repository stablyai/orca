// Shared turn status/copy for desktop translations and direct mobile rendering; platforms own their clocks.

import type { AgentSessionTurnRetryActivity } from '../../../agent-session/agent-session-wire'
import type { AgentTurnOutcome } from '../../../agent-status/lifecycle/agent-turn-outcome'
import { formatNativeChatDuration } from './native-chat-duration'
import { formatNativeChatRetryLabel } from './native-chat-retry-status'

export { formatNativeChatDuration }

/** The host's turn activity while an agent compacts; clients draw it as the compaction row running. */
export const NATIVE_CHAT_COMPACTING_ACTIVITY = 'Compacting the conversation'

// Escaped: the orcad server bundle must stay ASCII.
const BACKGROUND_WAIT_ACTIVITY = /^Waiting for (\d+) background tasks?\u2026$/

/** The host's turn activity while the agent's turn stays open only for its background tasks;
 *  clients that do not recognize it show it as written. */
export function nativeChatBackgroundWaitActivity(count: number): string {
  return `Waiting for ${count} background ${count === 1 ? 'task' : 'tasks'}\u2026`
}

/** The task count a background-wait activity names; null for any other activity. */
export function readNativeChatBackgroundWaitActivity(text: string): number | null {
  const count = BACKGROUND_WAIT_ACTIVITY.exec(text)?.[1]
  return count === undefined ? null : Number(count)
}

export const NATIVE_CHAT_TURN_STATUS_COPY = {
  thinking: 'Thinking',
  working: 'Working…',
  stopping: 'Stopping…',
  compacting: 'Compacting context…',
  waitingFor: 'Waiting for {{agent}}…',
  /** The same line while the message is still on its way to the agent. */
  sendingTo: 'Sending to {{agent}}…',
  /** The composer's placeholder while the chat reads Stopping, where the host queues sends. */
  queueAfterStop: 'Queue a message to run after the stop',
  /** The same where it does not: the host holds the send until the stop lands. */
  sendAfterStop: 'Send a message to run after the stop',
  workingFor: 'Working for {{value0}}',
  workedFor: 'Worked for {{value0}}',
  interruptedAfter: 'Interrupted after {{value0}}',
  failedAfter: 'Failed after {{value0}}',
  toggleDetails: 'Toggle turn details',
  responding: 'Agent is responding'
} as const

/** The composer's placeholder while the chat takes a message as usual. */
export const NATIVE_CHAT_COMPOSER_PLACEHOLDER = 'Ask anything, @ to mention files, / for commands'

/** The turn bar's copy key and duration: the running clock, then the settled one.
 *  Desktop maps this onto `translate`; mobile formats it directly. */
export function describeNativeChatTurnStatus({
  workedSeconds,
  elapsedSeconds,
  verdict
}: {
  workedSeconds?: number | null
  elapsedSeconds: number
  /** User Stop/replacement means interrupted; failures mean failed. Crash/quit/eviction cuts use finished wording because a separate notice explains the stop. */
  verdict?: AgentTurnOutcome
}): {
  key: 'workingFor' | 'workedFor' | 'interruptedAfter' | 'failedAfter'
  duration: string
} {
  return workedSeconds != null
    ? { key: settledTurnStatusKey(verdict), duration: formatNativeChatDuration(workedSeconds) }
    : { key: 'workingFor', duration: formatNativeChatDuration(elapsedSeconds) }
}

function settledTurnStatusKey(
  verdict: AgentTurnOutcome | undefined
): 'workedFor' | 'interruptedAfter' | 'failedAfter' {
  switch (verdict) {
    case 'cancellation':
    case 'superseded':
      return 'interruptedAfter'
    case 'failure':
      return 'failedAfter'
    case 'success':
    case 'interruption':
    case 'unconfirmed':
    case undefined:
      return 'workedFor'
  }
}

/** The two readings that label a live turn's tail line, carried together so a
 *  surface cannot pick up one without the other. */
export type NativeChatLiveTurnIndicator = {
  thinking: boolean
  activityText: string | null
  retry?: AgentSessionTurnRetryActivity | null
  /** A person's Stop is ending the turn. */
  stopping?: boolean
  /** This client's own Stop request is in flight: only then does its Stop control hold. */
  stopRequestInFlight?: boolean
  /** While stopping: a message sent now is queued as a card where the host queues sends, else sent
   *  for the host to hold until the stop lands. */
  afterStop?: 'queue' | 'send'
}

export type NativeChatActiveTurnLabel =
  | { source: 'retry'; retry: AgentSessionTurnRetryActivity }
  | { source: 'activity'; text: string }
  | { source: 'status'; key: 'thinking' | 'working' | 'stopping' }
  /** `delivering`: the agent has not taken the message yet, so the wait is not for its reply. */
  | { source: 'waiting'; agentName: string; delivering?: true }
  /** The agent is compacting its context: the line is drawn as the compaction row, running. */
  | { source: 'compacting' }
  /** The agent's turn stays open only for its background tasks. */
  | { source: 'backgroundWait'; count: number }

/** Label priority: Stop, provider retry, live provider activity, reasoning, the agent awaited. The turn bar owns the clock; share labels across desktop/mobile. */
export function describeNativeChatActiveTurnLabel({
  activityText,
  retry = null,
  thinking,
  stopping = false,
  waitingFor = null,
  delivering = false
}: {
  activityText?: string | null
  retry?: AgentSessionTurnRetryActivity | null
  thinking: boolean
  stopping?: boolean
  waitingFor?: string | null
  /** The awaited agent has not taken the message yet. */
  delivering?: boolean
}): NativeChatActiveTurnLabel {
  if (stopping) {
    return { source: 'status', key: 'stopping' }
  }
  if (retry) {
    return { source: 'retry', retry }
  }
  const text = activityText?.trim()
  if (text === NATIVE_CHAT_COMPACTING_ACTIVITY) {
    return { source: 'compacting' }
  }
  if (text) {
    const count = readNativeChatBackgroundWaitActivity(text)
    return count === null ? { source: 'activity', text } : { source: 'backgroundWait', count }
  }
  if (thinking) {
    return { source: 'status', key: 'thinking' }
  }
  return waitingFor
    ? { source: 'waiting', agentName: waitingFor, ...(delivering ? { delivering: true } : {}) }
    : { source: 'status', key: 'working' }
}

/** The live tail line's label in English. For platforms without i18n (mobile). */
export function formatNativeChatActiveTurnLabel(
  input: Parameters<typeof describeNativeChatActiveTurnLabel>[0]
): string {
  const label = describeNativeChatActiveTurnLabel(input)
  return label.source === 'retry'
    ? formatNativeChatRetryLabel(label.retry)
    : label.source === 'activity'
      ? label.text
      : label.source === 'backgroundWait'
        ? nativeChatBackgroundWaitActivity(label.count)
        : label.source === 'waiting'
          ? NATIVE_CHAT_TURN_STATUS_COPY[label.delivering ? 'sendingTo' : 'waitingFor'].replaceAll(
              '{{agent}}',
              label.agentName
            )
          : label.source === 'compacting'
            ? NATIVE_CHAT_TURN_STATUS_COPY.compacting
            : NATIVE_CHAT_TURN_STATUS_COPY[label.key]
}

/** Resolve the turn bar's label in English. For platforms without i18n (mobile). */
export function formatNativeChatTurnStatusLabel(input: {
  workedSeconds?: number | null
  elapsedSeconds: number
  verdict?: AgentTurnOutcome
}): string {
  const { key, duration } = describeNativeChatTurnStatus(input)
  return NATIVE_CHAT_TURN_STATUS_COPY[key].replaceAll('{{value0}}', duration)
}

export type NativeChatTurnTiming = {
  startedAt: number
  workedSeconds: number | null
}

export type NativeChatTurnStatus = {
  startedAt: number | null
  thinking: boolean
  workedSeconds: number | null
  /** How a settled turn ended, when the host recorded it. */
  verdict?: AgentTurnOutcome
}

export type NativeChatTurnTimingByTurn = Readonly<Record<string, NativeChatTurnTiming>>

/** The live turn's key when the transcript has no user message to hang it on. */
export const NATIVE_CHAT_UNANCHORED_TURN_KEY = '__unanchored__'

/** Share start/stop reduction across platforms; unchanged timing retains reference for update bailouts. */
export function reduceNativeChatTurnTiming(
  current: NativeChatTurnTimingByTurn,
  {
    activeTurnKey,
    previousActiveTurnKey,
    validTurnKeys,
    isWorking,
    workingStartedAt,
    now
  }: {
    activeTurnKey: string
    /** Prior key of a replaced optimistic echo; carry timing only if that old key left the transcript. Omit for ordinary restart. */
    previousActiveTurnKey?: string
    validTurnKeys: ReadonlySet<string>
    isWorking: boolean
    workingStartedAt?: number | null
    now: number
  }
): NativeChatTurnTimingByTurn {
  // Re-key replaced optimistic echoes so both running starts and settled durations survive the id swap.
  const replacedTiming =
    previousActiveTurnKey !== undefined &&
    previousActiveTurnKey !== activeTurnKey &&
    !validTurnKeys.has(previousActiveTurnKey) &&
    current[activeTurnKey] === undefined
      ? current[previousActiveTurnKey]
      : undefined
  let retained = replacedTiming ? { ...current, [activeTurnKey]: replacedTiming } : current
  for (const turnKey of Object.keys(retained)) {
    if (turnKey !== activeTurnKey && !validTurnKeys.has(turnKey)) {
      if (retained === current) {
        retained = { ...current }
      }
      delete (retained as Record<string, NativeChatTurnTiming>)[turnKey]
    }
  }

  const timing = retained[activeTurnKey]
  if (isWorking) {
    // Lifecycle may precede request-origin revision; retain the earlier anchor so publication order cannot reverse the clock.
    const startedAt =
      timing && timing.workedSeconds == null
        ? workingStartedAt === null || workingStartedAt === undefined
          ? timing.startedAt
          : Math.min(timing.startedAt, workingStartedAt)
        : (workingStartedAt ?? now)
    if (timing?.startedAt === startedAt && timing.workedSeconds == null) {
      return retained
    }
    return { ...retained, [activeTurnKey]: { startedAt, workedSeconds: null } }
  }

  if (timing?.workedSeconds != null) {
    return retained
  }
  const startedAt = timing?.startedAt ?? workingStartedAt
  if (startedAt == null) {
    return retained
  }
  return {
    ...retained,
    [activeTurnKey]: {
      startedAt,
      workedSeconds: Math.max(0, Math.floor((now - startedAt) / 1000))
    }
  }
}

/** A turn duration the execution host recorded, which outranks anything this
 *  platform observed locally. */
export type NativeChatSettledTurn = {
  startedAt: number
  workedSeconds: number
  verdict?: AgentTurnOutcome
}

/** Host duration or explicit null (running/unobserved end) overrides local timing; absent entries permit local fallback. */
export type NativeChatSettledTurns = ReadonlyMap<string, NativeChatSettledTurn | null>

/** Split active/settled statuses; host-recorded duration overrides local observation per turn, including explicit unknowns. */
export function selectNativeChatTurnStatuses(
  timingByTurn: NativeChatTurnTimingByTurn,
  {
    activeTurnKey,
    isWorking,
    workingStartedAt,
    thinking,
    settledByTurn
  }: {
    activeTurnKey: string
    isWorking: boolean
    workingStartedAt?: number | null
    /** Whether the active turn is reasoning right now, from its journal content. */
    thinking: boolean
    settledByTurn?: NativeChatSettledTurns
  }
): { active: NativeChatTurnStatus | null; completedByTurn: Record<string, NativeChatTurnStatus> } {
  const completedByTurn = Object.fromEntries(
    Object.entries(timingByTurn)
      .filter(([, timing]) => timing.workedSeconds != null)
      .map(([turnKey, timing]) => [
        turnKey,
        { startedAt: timing.startedAt, thinking: false, workedSeconds: timing.workedSeconds }
      ])
  ) as Record<string, NativeChatTurnStatus>
  for (const [turnKey, settled] of settledByTurn ?? []) {
    if (settled === null) {
      delete completedByTurn[turnKey]
      continue
    }
    completedByTurn[turnKey] = {
      startedAt: settled.startedAt,
      thinking: false,
      workedSeconds: settled.workedSeconds,
      ...(settled.verdict ? { verdict: settled.verdict } : {})
    }
  }
  const activeTiming = timingByTurn[activeTurnKey]
  return {
    active: isWorking
      ? {
          startedAt: activeTiming?.startedAt ?? workingStartedAt ?? null,
          thinking,
          workedSeconds: null
        }
      : (completedByTurn[activeTurnKey] ??
        // Keep the bar live until next-pass local settlement to avoid flicker; explicit host null still hides it.
        (activeTiming?.workedSeconds === null && !settledByTurn?.has(activeTurnKey)
          ? { startedAt: activeTiming.startedAt, thinking: false, workedSeconds: null }
          : null)),
    completedByTurn
  }
}

/** Elapsed whole seconds for a counting turn, tolerating a not-yet-stamped start. */
export function nativeChatElapsedSeconds(
  startedAt: number | null,
  fallbackStartedAt: number,
  now: number
): number {
  return Math.max(0, Math.floor((now - (startedAt ?? fallbackStartedAt)) / 1000))
}
