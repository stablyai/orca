// Continue an Orca-stopped turn: which cut is offered, and when a failed attempt still shows.

import type { StructuredAgentSessionHostCapabilityState } from '../../../agent-session/capabilities/structured-agent-session-host-capability'
import type { NativeChatOrcaStopCut } from './native-chat-orca-stop-cut'

/** `asked`: the cut and latest proven refused continuation this client asked to continue,
 *  hidden until a new refusal re-enables Continue or the cut closes. */
export type NativeChatInterruptedContinueAttempt = {
  asked: string | null
  failedOn: string | null
}

export const NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT: NativeChatInterruptedContinueAttempt = {
  asked: null,
  failedOn: null
}

function nativeChatInterruptedContinueKey(
  cut: Pick<NativeChatOrcaStopCut, 'turnItemId' | 'refusedContinuationId'>
): string {
  return JSON.stringify([cut.turnItemId, cut.refusedContinuationId ?? null])
}

export function nativeChatInterruptedContinueState(input: {
  capability: StructuredAgentSessionHostCapabilityState
  cut: NativeChatOrcaStopCut | null
  /** Also true while the host may take no turn: Continue starts one. */
  isWorking: boolean
  resuming: boolean
  attempt: NativeChatInterruptedContinueAttempt
}): {
  /** Unknown counts as able: a host that writes cause rows has Continue, and the words stay put. */
  continueAvailable: boolean
  offeredTurnItemId: string | null
  /** Guard key for the offered cut (turn + latest proven refused continuation id). */
  offeredKey: string | null
  /** A failed Continue shows until retry, dismissal, or a newer request from any client. */
  failed: boolean
} {
  const { capability, cut, attempt } = input
  const cutKey = cut ? nativeChatInterruptedContinueKey(cut) : null
  const offered =
    capability === 'supported' &&
    cut !== null &&
    !input.isWorking &&
    !input.resuming &&
    attempt.asked !== cutKey
  return {
    continueAvailable: capability !== 'unsupported',
    offeredTurnItemId: offered ? cut.turnItemId : null,
    offeredKey: offered ? cutKey : null,
    failed: attempt.failedOn !== null && cutKey === attempt.failedOn
  }
}

/** Nothing was accepted: offer the cut again, with one failure line that a retry replaces. */
export function failNativeChatInterruptedContinue(
  attempt: NativeChatInterruptedContinueAttempt,
  askKey: string
): NativeChatInterruptedContinueAttempt {
  return { asked: attempt.asked === askKey ? null : attempt.asked, failedOn: askKey }
}

/** False when the host took nothing; the host rechecks the cut under the session lock. */
export function nativeChatInterruptedContinueAccepted(
  answer: Promise<{ outcome?: string }>
): Promise<boolean> {
  return answer.then(
    (settled) => settled.outcome !== 'refused',
    () => false
  )
}
