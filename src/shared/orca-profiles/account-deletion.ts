import type { OrcaProfileAuthStatus } from './orca-profiles'

export const ORCA_CLOUD_ACCOUNT_SELF_DELETE_CAPABILITY = 'account.selfDelete'

export type AccountDeletionTeamBlocker = {
  name: string | null
  role: 'owner' | 'member'
}

export type AccountDeletionBlockerReason = 'team' | 'catch_all'

export type AccountDeletionPreview = {
  email: string
  blocked: boolean
  blockerReason: AccountDeletionBlockerReason | null
  teams: AccountDeletionTeamBlocker[]
}

export type AccountDeletionPreviewResult =
  | { status: 'ok'; preview: AccountDeletionPreview }
  | { status: 'unconfigured' | 'reconnect-required' | 'rate-limited' }
  | { status: 'failed'; error: string }

export type AccountDeletionStartArgs = {
  email: string
}

export type AccountDeletionStartResult =
  | { status: 'deleting' }
  | { status: 'started_with_problem' }
  | { status: 'blocked'; blockerReason?: AccountDeletionBlockerReason | null }
  | { status: 'failed'; error: string; errorCode?: string }

// Copied text can carry invisible direction marks around the address.
const EDGE_SPACES_AND_DIRECTION_MARKS =
  /^[\s\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+|[\s\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+$/g

export function trimTypedEmail(typed: string): string {
  return typed.replace(EDGE_SPACES_AND_DIRECTION_MARKS, '')
}

/** Trims the ends only: a mark inside the address still makes it a different one. */
export function typedEmailMatchesAccount(typed: string, accountEmail: string): boolean {
  const expected = accountEmail.trim().toLowerCase()
  return expected.length > 0 && trimTypedEmail(typed).toLowerCase() === expected
}

/** UI gate only: the server enforces eligibility on GET/POST /v1/desktop/account/deletion. */
export function isOrcaAccountSelfDeleteAvailable(
  auth: OrcaProfileAuthStatus | null | undefined
): boolean {
  return (
    auth?.state === 'connected' &&
    auth.capabilities?.flags[ORCA_CLOUD_ACCOUNT_SELF_DELETE_CAPABILITY] === true
  )
}
