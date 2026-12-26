import { compareAppVersions, isValidAppVersion } from '../app-lifecycle/identity/app-version'
import type { OrcaCloudCapabilities } from './orca-cloud-capabilities'
import type { OrcaProfileAuthStatus } from './orca-profiles'

import type { OrcaCloudTeamPolicy } from './orca-cloud-team-policy-schema'

export type { RequiredPluginRule, OrcaCloudTeamPolicy } from './orca-cloud-team-policy-schema'

export const ORCA_CLOUD_TEAM_SETTINGS = 'team_settings'
export const ORCA_CLOUD_DESKTOP_REPORTING = 'desktop.deviceReporting'

export const ORCA_CLOUD_TEAM_POLICY_FLAGS = {
  mobileRelay: 'relay.use',
  bots: 'desktop.bots',
  computerUse: 'desktop.computerUse',
  agentFullAccess: 'agents.fullAccess',
  browserUse: 'desktop.browserUse',
  browserCookieImport: 'browser.cookieImport',
  browserPasswordImport: 'browser.passwordImport',
  browserAgentCookieAccess: 'browser.agentCookieAccess',
  browserExtensions: 'browser.extensions',
  cloudVoice: 'voice.cloud',
  keepAwake: 'desktop.keepAwake',
  artifactSharing: 'artifacts.share',
  skillSharing: 'skills.share',
  plugins: 'desktop.plugins',
  officialPlugins: 'plugins.official',
  communityPlugins: 'plugins.community',
  allowMemberSources: 'plugins.memberSources'
} as const

export type OrcaCloudTeamFeatureFlag =
  (typeof ORCA_CLOUD_TEAM_POLICY_FLAGS)[keyof typeof ORCA_CLOUD_TEAM_POLICY_FLAGS]

export function getGoverningTeamCapabilities(
  capabilities: OrcaCloudCapabilities | undefined
): OrcaCloudCapabilities | undefined {
  return capabilities?.flags?.[ORCA_CLOUD_TEAM_SETTINGS] === true &&
    capabilities.teamPolicy?.orgIds?.length
    ? capabilities
    : undefined
}

export function getDesktopReportingOrgIds(
  capabilities: OrcaCloudCapabilities | undefined
): string[] {
  if (capabilities?.flags[ORCA_CLOUD_DESKTOP_REPORTING] !== true) {
    return []
  }
  const policy = getGoverningTeamCapabilities(capabilities)?.teamPolicy
  return policy?.reportingOrgIds?.filter((id) => policy.orgIds.includes(id)) ?? []
}

export function isOrcaCloudTeamFeatureBlocked(
  auth: OrcaProfileAuthStatus | null,
  flag: OrcaCloudTeamFeatureFlag
): boolean {
  return getOrcaCloudTeamCapabilities(auth)?.flags[flag] === false
}

export function getOrcaCloudTeamCapabilities(
  auth: OrcaProfileAuthStatus | null
): OrcaCloudCapabilities | undefined {
  return auth?.state === 'connected' && auth.cloud
    ? getGoverningTeamCapabilities(auth.capabilities)
    : undefined
}

/**
 * Whether the client is below the team policy's minimumVersion and must take the
 * required update even when local automatic updates are Off or disableUpdates is set.
 */
export function teamRequiresMinimumUpdateFor(
  policy: Pick<OrcaCloudTeamPolicy, 'minimumVersion'> | undefined,
  currentVersion: string | null
): boolean {
  return (
    policy?.minimumVersion !== undefined &&
    currentVersion !== null &&
    isValidAppVersion(currentVersion) &&
    compareAppVersions(currentVersion, policy.minimumVersion) < 0
  )
}

/**
 * Whether the team's disableUpdates veto applies to this client. Mirrors the main
 * process's isTeamUpdatesDisabled: a client below the policy's minimumVersion must
 * still be able to check for and take the required update.
 */
export function teamDisablesUpdatesFor(
  policy: Pick<OrcaCloudTeamPolicy, 'disableUpdates' | 'minimumVersion'> | undefined,
  currentVersion: string | null
): boolean {
  if (policy?.disableUpdates !== true) {
    return false
  }
  return !teamRequiresMinimumUpdateFor(policy, currentVersion)
}

export function managesUpdates(
  policy:
    | Pick<
        OrcaCloudTeamPolicy,
        'updateChannel' | 'updateDelayDays' | 'minimumVersion' | 'disableUpdates' | 'forceUpdates'
      >
    | undefined
): boolean {
  return (
    policy?.updateChannel !== undefined ||
    policy?.updateDelayDays !== undefined ||
    policy?.minimumVersion !== undefined ||
    policy?.disableUpdates === true ||
    policy?.forceUpdates === true
  )
}
