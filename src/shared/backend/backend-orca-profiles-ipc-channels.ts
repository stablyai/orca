import { ACCOUNT_AVATAR_CHANGED } from '../orca-profiles/account-avatar'
import {
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from '../orca-profiles/orca-profile-channels'

export const ORCA_PROFILE_ACTION_CHANNELS = [
  'orcaProfiles:createLocal',
  'orcaProfiles:switch',
  'orcaProfiles:transferProject',
  'orcaProfiles:findProjectProfiles',
  'orcaProfiles:createCloudLinked'
] as const

export const ORCA_SIGN_IN_CHANNELS = [
  'orcaProfiles:connectCurrent',
  'orcaProfiles:cancelSignIn'
] as const

export const ORCA_ACCOUNT_SESSION_CHANNELS = [
  'orcaProfiles:refreshAuth',
  'orcaProfiles:signOutCurrent',
  'orcaProfiles:selectOrg',
  'orcaProfiles:openCloudConsole'
] as const

export const ORCA_ACCOUNT_DELETION_CHANNELS = [
  'orcaProfiles:accountDeletionPreview',
  'orcaProfiles:accountDeletionStart'
] as const

export const ORCA_ACCOUNT_AVATAR_CHANNELS = [
  'orcaProfiles:readAvatar',
  'orcaProfiles:beginAvatar',
  'orcaProfiles:saveAvatar',
  'orcaProfiles:resetAvatar'
] as const

export const BACKEND_ORCA_PROFILES_IPC_INVOKE_CHANNELS = [
  'orcaProfiles:authStatus',
  'orcaProfiles:signInProgress',
  ...ORCA_ACCOUNT_AVATAR_CHANNELS,
  ...ORCA_PROFILE_ACTION_CHANNELS,
  ...ORCA_SIGN_IN_CHANNELS,
  ...ORCA_ACCOUNT_SESSION_CHANNELS,
  ...ORCA_ACCOUNT_DELETION_CHANNELS
] as const

export const BACKEND_ORCA_PROFILES_HOST_SEND_CHANNELS = [
  ACCOUNT_AVATAR_CHANGED,
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
] as const
