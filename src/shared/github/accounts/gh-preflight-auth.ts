export type GhPreflightAuth = {
  authenticated: boolean
  authUnconfirmed?: true
}

// Older hosts omit this marker, as do conclusive sign-in results.
export function isGhAuthUnconfirmed(status: GhPreflightAuth | undefined): boolean {
  return status?.authUnconfirmed === true
}
