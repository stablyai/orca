import { compareAppVersions, isValidAppVersion } from '../app-lifecycle/identity/app-version'
import type { PluginMarketplaceGitSource } from '../plugins/catalog/plugin-marketplace'
import type { OrcaCloudCapabilities } from './orca-cloud-capabilities'
import type { OrcaProfileAuthStatus } from './orca-profiles'

export type RequiredPluginRule = {
  pluginKey: string
  catalog: 'official' | 'community' | PluginMarketplaceGitSource
  version: string
}

export type OrcaCloudTeamPolicy = {
  orgIds: string[]
  reportingOrgIds?: string[]
  internalCatalogs?: PluginMarketplaceGitSource[]
  internalCatalogAttribution?: { catalog: PluginMarketplaceGitSource; teamNames: string[] }[]
  requiredPlugins?: string[]
  requiredPluginRules?: RequiredPluginRule[]
  blockedPlugins?: string[]
  updateChannel?: 'stable' | 'rc'
  updateDelayDays?: number
  minimumVersion?: string
  disableUpdates?: boolean
  forceUpdates?: boolean
  forceUpdateDelayDays?: number
  forceUsesMemberDelay?: boolean
  restartDeadlineHours?: number
  disableTelemetry?: boolean
}

export const ORCA_CLOUD_TEAM_SETTINGS = 'team_settings'
export const ORCA_CLOUD_DESKTOP_REPORTING = 'desktop.deviceReporting'

export const ORCA_CLOUD_TEAM_POLICY_FLAGS = {
  mobileRelay: 'relay.use',
  bots: 'desktop.bots',
  computerUse: 'desktop.computerUse',
  browserUse: 'desktop.browserUse',
  keepAwake: 'desktop.keepAwake',
  artifactSharing: 'artifacts.share',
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
  return capabilities?.flags[ORCA_CLOUD_TEAM_SETTINGS] === true &&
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
