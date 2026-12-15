// topod stopped idle, not crashed: a desktop leaves it down until the user needs it (#46567).

/** Sent after admission is fenced with no counted request in flight: nothing unanswered ran. */
export const TOPOD_IDLE_STOP_CLOSE_CODE = 4410
export const TOPOD_IDLE_STOP_CLOSE_REASON = 'topod stopped idle'
/** The same idle stop with a counted request still running: that request may have run. */
export const TOPOD_STOPPING_CLOSE_CODE = 1012
export const TOPOD_STOPPING_CLOSE_REASON = 'topod stopping'

/** Whether a close says topod stopped idle, either way: a desktop leaves it down, never redials. */
export function isTopodIdleStopClose(code: number | undefined, reason?: string): boolean {
  return (
    code === TOPOD_IDLE_STOP_CLOSE_CODE ||
    (code === TOPOD_STOPPING_CLOSE_CODE && reason === TOPOD_STOPPING_CLOSE_REASON)
  )
}

/** A request refused, undispatched, because its host stopped idle (or is stopping). */
export const RUNTIME_IDLE_STOPPED_ERROR_CODE = 'runtime_idle_stopped'
export const RUNTIME_IDLE_STOPPED_MESSAGE =
  'This host stopped while idle. Open its workspace or start a terminal to start it again.'
