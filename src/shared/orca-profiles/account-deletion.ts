import type { OrcaProfileAuthStatus } from './orca-profiles'

export const ORCA_CLOUD_ACCOUNT_SELF_DELETE_CAPABILITY = 'account.selfDelete'

export type AccountDeletionTeamBlocker = {
  orgId: string
  name: string
  role: 'owner' | 'member'
}

export type AccountDeletionBlockerReason = 'team_membership' | 'manual_review'

export type AccountDeletionDeletesSummary = {
  sharedArtifacts: number
  personalSkillsAndBots: number
  botCloudConnections: boolean
  relayPairings: boolean
  cloudLoginsAndSettings: boolean
}

export type AccountDeletionPreview = {
  email: string
  blocked: boolean
  blockerReason: AccountDeletionBlockerReason | null
  teams: AccountDeletionTeamBlocker[]
  deletes: AccountDeletionDeletesSummary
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
  | { status: 'cancelled' }
  | { status: 'failed'; error: string; errorCode?: string }

/** UI gate only: the server enforces eligibility on GET/POST /v1/desktop/account/deletion. */
export function isOrcaAccountSelfDeleteAvailable(
  auth: OrcaProfileAuthStatus | null | undefined
): boolean {
  return (
    auth?.state === 'connected' &&
    auth.capabilities?.flags[ORCA_CLOUD_ACCOUNT_SELF_DELETE_CAPABILITY] === true
  )
}
