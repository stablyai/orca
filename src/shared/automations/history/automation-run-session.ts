import { automationRunFailure, type AutomationRunFailure } from './automation-run-failure-copy'

/** An automation's own choice for its run sessions; absent fields follow the host's defaults. */
export type AutomationRunSessionClose = {
  /** Close a run's session this many minutes after its agent went idle; 0 means never. */
  idleMinutes?: number
  /** Close a run's session this many minutes after its agent started waiting for you; 0 means never. */
  waitingMinutes?: number
  /** Keep earlier runs' sessions when a new run starts; they still close on their timers. */
  keepPreviousRunSession?: boolean
}

export type RunSessionCloseDefaults = { idleMinutes: number; waitingMinutes: number }

export const DEFAULT_RUN_SESSION_CLOSE: RunSessionCloseDefaults = {
  idleMinutes: 120,
  waitingMinutes: 24 * 60
}

/** A timer of null never closes. */
export type ResolvedRunSessionClose = {
  idleMs: number | null
  waitingMs: number | null
  keepPreviousRunSession: boolean
}

/** The host's defaults, in Settings › Automations; 0 means never. Read by the host that runs the automation. */
export type AutomationRunCloseSettings = {
  /** Minutes before a finished run's idle session closes. */
  automationRunIdleCloseMinutes?: number
  /** Minutes before a run session waiting for you closes. */
  automationRunWaitingCloseMinutes?: number
}

/** Where a run's session is now. `interactive` (someone typed in it) and `closed` are final. */
export type AutomationRunSessionPhase = 'working' | 'idle' | 'waiting' | 'interactive' | 'closed'

export type AutomationRunSessionClosedReason = 'idle' | 'waiting' | 'next_run'

/** The failure of an unfinished run whose session a timer, or the next run, closed. */
export function runSessionClosedFailure(
  reason: AutomationRunSessionClosedReason | undefined
): AutomationRunFailure {
  return automationRunFailure(
    reason === 'waiting'
      ? 'sessionClosedWaiting'
      : reason === 'idle'
        ? 'sessionClosedIdle'
        : 'sessionClosedBeforeResult'
  )
}

/** Persisted on the run, so timers count from the same moment across restarts. */
export type AutomationRunSessionState = {
  phase: AutomationRunSessionPhase
  since: number
  closedReason?: AutomationRunSessionClosedReason
  /** The host's limit for an idle or waiting phase, so clients show it; null means never. */
  limitMs?: number | null
}

export type ObservedRunSession = {
  /** null when the agent reports nothing (e.g. right after a restart). */
  phase: 'working' | 'idle' | 'waiting' | null
  /** When the agent entered that phase, if it says. */
  since: number | null
  typedByUser: boolean
}

export type RunSessionCloseDecision =
  | { close: false; closesAt: number | null }
  | { close: true; reason: 'idle' | 'waiting' }

function minutesSetting(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

function minutesToMs(minutes: number): number | null {
  return minutes === 0 ? null : minutes * 60_000
}

export function resolveRunSessionClose(
  own: AutomationRunSessionClose | undefined,
  defaults: Partial<RunSessionCloseDefaults> | undefined
): ResolvedRunSessionClose {
  const idle = minutesSetting(defaults?.idleMinutes, DEFAULT_RUN_SESSION_CLOSE.idleMinutes)
  const waiting = minutesSetting(defaults?.waitingMinutes, DEFAULT_RUN_SESSION_CLOSE.waitingMinutes)
  return {
    idleMs: minutesToMs(minutesSetting(own?.idleMinutes, idle)),
    waitingMs: minutesToMs(minutesSetting(own?.waitingMinutes, waiting)),
    keepPreviousRunSession: own?.keepPreviousRunSession === true
  }
}

function isFinalPhase(phase: AutomationRunSessionPhase | undefined): boolean {
  return phase === 'interactive' || phase === 'closed'
}

/** Keep the persisted start of a phase that has not changed, so a restart never resets a timer. */
export function nextRunSessionState(
  previous: AutomationRunSessionState | undefined,
  observed: ObservedRunSession,
  now: number
): AutomationRunSessionState {
  if (previous && isFinalPhase(previous.phase)) {
    return previous
  }
  if (observed.typedByUser) {
    return { phase: 'interactive', since: now }
  }
  const phase = observed.phase ?? previous?.phase ?? 'working'
  if (previous?.phase === phase) {
    // The agent left and re-entered the phase between two checks: its timer starts again.
    const entered = observed.phase === phase ? observed.since : null
    return entered !== null && entered > previous.since
      ? { ...previous, since: Math.min(now, entered) }
      : previous
  }
  const since = Math.min(now, Math.max(observed.since ?? now, previous?.since ?? 0))
  return { phase, since }
}

export function runSessionLimitMs(
  phase: AutomationRunSessionPhase,
  policy: ResolvedRunSessionClose
): number | null {
  if (phase === 'idle') {
    return policy.idleMs
  }
  return phase === 'waiting' ? policy.waitingMs : null
}

/** Close an idle or waiting session once its timer ran out; never one someone typed in or is viewing. */
export function decideRunSessionClose(
  state: AutomationRunSessionState,
  policy: ResolvedRunSessionClose,
  now: number,
  viewedNow: boolean
): RunSessionCloseDecision {
  if (state.phase !== 'idle' && state.phase !== 'waiting') {
    return { close: false, closesAt: null }
  }
  const limit = runSessionLimitMs(state.phase, policy)
  if (limit === null) {
    return { close: false, closesAt: null }
  }
  const closesAt = state.since + limit
  return now >= closesAt && !viewedNow
    ? { close: true, reason: state.phase }
    : { close: false, closesAt }
}

/** A new run closes earlier runs' idle or waiting sessions unless the automation keeps them or
 *  reuses its session; one still working is left to its own timer. */
export function closesPreviousRunSessions(
  automation: { reuseSession?: boolean; runSessionClose?: AutomationRunSessionClose },
  previous: AutomationRunSessionState | undefined
): boolean {
  return (
    !automation.reuseSession &&
    automation.runSessionClose?.keepPreviousRunSession !== true &&
    (previous?.phase === 'idle' || previous?.phase === 'waiting')
  )
}

export type RunSessionTimerView = {
  phase: 'idle' | 'waiting'
  elapsedMs: number
  /** null means never; undefined when the host did not say. */
  limitMs: number | null | undefined
}

/** What a run's card shows: how long it has been idle or waiting, and the host's limit. */
export function runSessionTimerView(
  state: AutomationRunSessionState | undefined,
  now: number
): RunSessionTimerView | null {
  if (!state || (state.phase !== 'idle' && state.phase !== 'waiting')) {
    return null
  }
  return { phase: state.phase, elapsedMs: Math.max(0, now - state.since), limitMs: state.limitMs }
}

export type RunSessionDurationPart = { value: number; unit: 'minute' | 'hour' | 'day' }

/** The largest whole unit, for narrow labels like 14h or 2d. */
export function runSessionDurationPart(ms: number): RunSessionDurationPart {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes < 60) {
    return { value: minutes, unit: 'minute' }
  }
  const hours = Math.floor(minutes / 60)
  return hours < 48
    ? { value: hours, unit: 'hour' }
    : { value: Math.floor(hours / 24), unit: 'day' }
}

/** A configured limit in the largest unit that holds it exactly, so 90 minutes never reads 1h. */
export function exactRunSessionDurationPart(ms: number): RunSessionDurationPart {
  const minutes = Math.round(Math.max(0, ms) / 60_000)
  if (minutes < 60 || minutes % 60 !== 0) {
    return { value: minutes, unit: 'minute' }
  }
  const hours = minutes / 60
  return hours < 48 || hours % 24 !== 0
    ? { value: hours, unit: 'hour' }
    : { value: hours / 24, unit: 'day' }
}

/** Choices offered in settings and the editor, in minutes; 0 is Never. */
export const RUN_SESSION_CLOSE_CHOICES = [
  30, 60, 120, 360, 720, 1440, 2880, 7200, 10080, 0
] as const
