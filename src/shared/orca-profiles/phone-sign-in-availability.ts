import { ORCA_CLOUD_PHONE_SIGN_IN_FLAG } from './orca-cloud-capabilities'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS
} from './orca-cloud-team-policy'
import type { OrcaProfileAuthStatus } from './orca-profiles'

/** UI only: the account a phone signs in to so it can open this computer; null while phones can't. */
export function phoneSignInEmail(auth: OrcaProfileAuthStatus | null): string | null {
  const available =
    auth?.state === 'connected' &&
    auth.capabilities?.flags?.[ORCA_CLOUD_PHONE_SIGN_IN_FLAG] === true &&
    !isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  return (available && auth.cloud?.email.trim()) || null
}
