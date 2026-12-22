import { isCodexUsageSignInRequired } from '../../agent-accounts/codex/codex-auth-errors'
type SignInReading = {
  provider: string
  status: string
  updatedAt: number
  error: string | null
  usageMetadata?: { failureKind?: string; signedOutAt?: number; unverifiableOwner?: boolean }
}

/** A confirmed sign-out. A Codex `stale-token` 401 may be a lapsed access token Codex renews on
 *  its next run, so it is not one. */
export function readingNeedsSignIn(reading: SignInReading): boolean {
  const failure = reading.usageMetadata?.failureKind
  return reading.provider === 'codex'
    ? reading.status === 'error' && failure !== 'stale-token' && isCodexUsageSignInRequired(reading)
    : failure === 'missing-credentials'
}

/** When this login was last seen signed out; a later failure that isn't about sign-in keeps it. */
export function usageSignedOutAt(reading: SignInReading): number | undefined {
  if (reading.status === 'ok') {
    return undefined
  }
  return (
    reading.usageMetadata?.signedOutAt ??
    (readingNeedsSignIn(reading) ? reading.updatedAt : undefined)
  )
}
