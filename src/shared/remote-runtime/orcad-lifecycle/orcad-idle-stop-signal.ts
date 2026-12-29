// orcad stopped idle, not crashed: a desktop leaves it down until the user needs it (#46567).

/** Sent after admission is fenced with no counted request in flight: nothing unanswered ran. */
export const ORCAD_IDLE_STOP_CLOSE_CODE = 4410
export const ORCAD_IDLE_STOP_CLOSE_REASON = 'orcad stopped idle'
/** The same close when the terminal daemon also retired: no terminal is left. */
export const ORCAD_IDLE_STOP_TERMINALS_ENDED_REASON = 'orcad stopped idle, terminals ended'
/** The same idle stop with a counted request still running: that request may have run. */
export const ORCAD_STOPPING_CLOSE_CODE = 1012
export const ORCAD_STOPPING_CLOSE_REASON = 'orcad stopping'

/** Whether a close says orcad stopped idle, either way: a desktop leaves it down, never redials. */
export function isOrcadIdleStopClose(code: number | undefined, reason?: string): boolean {
  return (
    code === ORCAD_IDLE_STOP_CLOSE_CODE ||
    (code === ORCAD_STOPPING_CLOSE_CODE && reason === ORCAD_STOPPING_CLOSE_REASON)
  )
}

/** Whether an idle stop also proves that no terminal is left; older hosts never say so. */
export function isTerminalsEndedClose(code: number | undefined, reason?: string): boolean {
  return code === ORCAD_IDLE_STOP_CLOSE_CODE && reason === ORCAD_IDLE_STOP_TERMINALS_ENDED_REASON
}

/** A request refused, undispatched, because its host stopped idle (or is stopping). */
export const RUNTIME_IDLE_STOPPED_ERROR_CODE = 'runtime_idle_stopped'
export const RUNTIME_IDLE_STOPPED_MESSAGE =
  'This host stopped while idle. Open its workspace or start a terminal to start it again.'
