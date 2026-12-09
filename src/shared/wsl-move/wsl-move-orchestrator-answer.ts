/**
 * The user's answer to a distro's move prompt (Not now, Don't ask again). Stage 2 moves only
 * distros that never answered, so the answer outlives every state the record passes through.
 */
import type {
  WslMoveOrchestratorAnswer,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from './wsl-move-orchestrator-types'

/**
 * The stored answer. A record from before the field (no key) answered if its parked state says
 * so, including a `not-now` park: blocking is the safe side. This build writes null for none, so
 * its own internal cancel park is never read as the user's Not now.
 */
export function wslMoveOrchestratorAnswerOf(
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorAnswer | undefined {
  if (record.answer !== undefined) {
    return record.answer ?? undefined
  }
  const { state } = record
  if (state.kind !== 'parked') {
    return undefined
  }
  if (state.cause === 'not-asked') {
    return { choice: 'not-asked' }
  }
  return state.reason === 'not-now' && state.until !== undefined
    ? { choice: 'not-now', until: state.until }
    : undefined
}

/** The parked state an answer stands for, where an event would otherwise free the distro. */
export function wslMoveOrchestratorAnsweredState(
  answer: WslMoveOrchestratorAnswer | undefined
): WslMoveOrchestratorState | null {
  if (!answer) {
    return null
  }
  return answer.choice === 'not-asked'
    ? { kind: 'parked', reason: 'declined', cause: 'not-asked' }
    : { kind: 'parked', reason: 'not-now', until: answer.until }
}
