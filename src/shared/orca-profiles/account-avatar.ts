import type { OrcaProfileAuthStatus } from './orca-profiles'

export const ACCOUNT_AVATAR_SIZE = 128
export const ACCOUNT_AVATAR_CHANGED = 'orcaProfiles:avatarChanged'

export function accountAvatarKey(
  profileId: string,
  signInOrigin: string | undefined,
  userId: string
): string {
  return JSON.stringify([profileId, signInOrigin, userId])
}

export function connectedAvatarKey(status: OrcaProfileAuthStatus | null): string | null {
  return status?.state === 'connected' && status.cloud?.userId
    ? accountAvatarKey(status.activeProfileId, status.signInOrigin, status.cloud.userId)
    : null
}
