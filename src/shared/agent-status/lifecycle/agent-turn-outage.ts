import { agentTurnHitUsageLimit } from './agent-turn-usage-limit'
import type { AgentTurnFailure } from './main-agent-status'

// Claude's StopFailure errors, then Codex's rollout codes.
const OUTAGE_ERRORS: ReadonlySet<string> = new Set([
  'server_error',
  'rate_limit',
  'internal_server_error',
  'server_overloaded',
  'http_connection_failed',
  'response_stream_connection_failed',
  'response_stream_disconnected',
  'response_too_many_failed_attempts'
])
// Codex files a refused sign-in under a failed connection, and says only in words that an answer was cut.
const REFUSED = /^unexpected status 4(?!08|29)\d\d\b/i
const ANSWER_CUT = /^stream disconnected before completion/i

/** Whether a failed turn could not reach its model, or found it overloaded: that passes by itself. */
export function agentTurnHitOutage(failure: AgentTurnFailure | undefined): boolean {
  if (!failure || agentTurnHitUsageLimit(failure)) {
    return false
  }
  const message = failure.message ?? ''
  return OUTAGE_ERRORS.has(failure.error) ? !REFUSED.test(message) : ANSWER_CUT.test(message)
}
