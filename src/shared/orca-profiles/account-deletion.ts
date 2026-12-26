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

/** Names the deleted account, so the desktop's follow-up sign-out cannot hit another one. */
export type DesktopAccountDeletionStartResult =
  | Exclude<AccountDeletionStartResult, { status: 'deleting' | 'started_with_problem' }>
  | { status: 'deleting'; userId: string }
  | { status: 'started_with_problem'; userId: string }

// Copied text can carry invisible direction marks around the address.
const SPACE_OR_DIRECTION_MARK = /[\s\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

/** Walks in from each end: a `+$` pattern takes quadratic time on a long run of spaces in a large paste. */
export function trimTypedEmail(typed: string): string {
  let start = 0
  let end = typed.length
  while (start < end && SPACE_OR_DIRECTION_MARK.test(typed[start])) {
    start++
  }
  while (end > start && SPACE_OR_DIRECTION_MARK.test(typed[end - 1])) {
    end--
  }
  return typed.slice(start, end)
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
