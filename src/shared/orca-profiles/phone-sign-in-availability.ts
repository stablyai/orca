import { ORCA_CLOUD_PHONE_SIGN_IN_FLAG } from './orca-cloud-capabilities'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS
} from './orca-cloud-team-policy'
import type { OrcaProfileAuthStatus } from './orca-profiles'

/** UI only: whether phones signed in to this account can open this computer. */
export function canPhonesSignInToOpen(auth: OrcaProfileAuthStatus | null): boolean {
  return (
    auth?.state === 'connected' &&
    auth.capabilities?.flags[ORCA_CLOUD_PHONE_SIGN_IN_FLAG] === true &&
    !isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  )
}
