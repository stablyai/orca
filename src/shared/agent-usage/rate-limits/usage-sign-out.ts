import { isCodexUsageSignInRequired } from '../../agent-accounts/codex/codex-auth-errors'
import type { ProviderRateLimits } from './rate-limit-types'

/** A confirmed sign-out. A Codex `stale-token` 401 may be a lapsed access token Codex renews on
 *  its next run, so it is not one. */
export function readingNeedsSignIn(reading: ProviderRateLimits): boolean {
  const failure = reading.usageMetadata?.failureKind
  return reading.provider === 'codex'
    ? reading.status === 'error' && failure !== 'stale-token' && isCodexUsageSignInRequired(reading)
    : failure === 'missing-credentials'
}

/** When this login was last seen signed out; a later failure that isn't about sign-in keeps it. */
export function usageSignedOutAt(reading: ProviderRateLimits): number | undefined {
  if (reading.status === 'ok') {
    return undefined
  }
  return (
    reading.usageMetadata?.signedOutAt ??
    (readingNeedsSignIn(reading) ? reading.updatedAt : undefined)
  )
}

/** Claude refuses every turn of this login, usually because its plan ended. */
export const hasNoClaudePlan = (reading: ProviderRateLimits): boolean =>
  reading.provider === 'claude' && reading.usageMetadata?.failureKind === 'no-subscription'

/** When Claude refused the plan, not when that answer was last repeated. */
export const claudePlanRefusedAt = (reading: ProviderRateLimits): number | undefined =>
  hasNoClaudePlan(reading) ? (reading.usageMetadata?.planRefusedAt ?? reading.updatedAt) : undefined

/** Paying again doesn't tell Orca, so an account without a plan gets another try a day later. */
export const CLAUDE_NO_PLAN_COOLDOWN_MS = 24 * 60 * 60 * 1000

/** When this login was last seen unable to run a turn, signed out or lately without a plan. */
export function usageLoginRefusedAt(reading: ProviderRateLimits, now: number): number | undefined {
  const signedOutAt = usageSignedOutAt(reading)
  const planRefusedAt = claudePlanRefusedAt(reading)
  return planRefusedAt === undefined || now - planRefusedAt >= CLAUDE_NO_PLAN_COOLDOWN_MS
    ? signedOutAt
    : Math.max(planRefusedAt, signedOutAt ?? 0)
}
