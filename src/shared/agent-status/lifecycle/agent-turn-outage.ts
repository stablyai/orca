import { agentTurnHitUsageLimit } from './agent-turn-usage-limit'
import type { AgentTurnFailure } from './main-agent-status'

// Claude's StopFailure errors, then Codex's rollout codes.
const OUTAGE_ERRORS: ReadonlySet<string> = new Set([
  'server_error',
  'internal_server_error',
  'server_overloaded',
  'http_connection_failed',
  'response_stream_connection_failed',
  'response_stream_disconnected',
  'response_too_many_failed_attempts'
])
// Codex files a refused sign-in under a failed or cut connection, and says only in words that an answer was cut.
const REFUSED = /\bunexpected status 4(?!08|29)\d\d\b/i
const ANSWER_CUT = /^stream disconnected before completion/i
// Codex can also wrap a safety refusal in those words.
const SAFETY_REFUSAL = /\brefused this request \(safety filter: /i
// Claude also files spent credits and a missing entitlement under `rate_limit`; only these words pass by themselves.
const THROTTLED = /\brequest rejected \(429\)|\boverloaded\b/i
const NEEDS_CREDITS = /\bextra usage\b|\busage credits\b/i

/** Whether a failed turn could not reach its model, or found it overloaded: that passes by itself. */
export function agentTurnHitOutage(failure: AgentTurnFailure | undefined): boolean {
  if (!failure || agentTurnHitUsageLimit(failure)) {
    return false
  }
  const message = failure.message ?? ''
  if (SAFETY_REFUSAL.test(message)) {
    return false
  }
  if (failure.error === 'rate_limit') {
    return THROTTLED.test(message) && !NEEDS_CREDITS.test(message)
  }
  return !REFUSED.test(message) && (OUTAGE_ERRORS.has(failure.error) || ANSWER_CUT.test(message))
}
