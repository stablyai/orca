import type { AgentTurnFailure } from './main-agent-status'

// Claude's CLI reports its limit only in the words of a rate-limit error.
const CLAUDE_LIMIT_LINE =
  /\bhit your (?:[\w-]+ )*limit\b|\busage limit\b|\bexceeded the 5-hour usage quota\b/i

/** Whether a failed turn stopped at the account's usage limit, which a wait mends. */
export function agentTurnHitUsageLimit(failure: AgentTurnFailure | undefined): boolean {
  return (
    failure !== undefined &&
    (failure.usageLimit !== undefined ||
      failure.error === 'usage_limit_exceeded' ||
      (failure.error === 'rate_limit' && CLAUDE_LIMIT_LINE.test(failure.message ?? '')))
  )
}
