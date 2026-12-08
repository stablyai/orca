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
 * The stored answer, or a "Don't ask again" a record from before the field shows in its state.
 * A `not-now` park alone is no answer: Orca's own cancel parks that way too.
 */
export function wslMoveOrchestratorAnswerOf(
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorAnswer | undefined {
  if (record.answer) {
    return record.answer
  }
  const { state } = record
  if (state.kind !== 'parked') {
    return undefined
  }
  return state.cause === 'not-asked' ? { choice: 'not-asked' } : undefined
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
