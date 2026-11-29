import { compareAppVersions, isValidAppVersion } from '../../app-lifecycle/identity/app-version'
import type { UpdateStatus } from '../../updater/update-status-types'
import type { RemoteServerHostReport } from './remote-server-update-entry'

/** This app's version when the server runs a newer one; updating the server can't close that gap. */
export function getRemoteServerNewerThanClientVersion(entry: {
  currentVersion: string | null
  clientVersion?: string | null
}): string | null {
  const { currentVersion, clientVersion } = entry
  return currentVersion &&
    clientVersion &&
    isValidAppVersion(currentVersion) &&
    isValidAppVersion(clientVersion) &&
    compareAppVersions(currentVersion, clientVersion) > 0
    ? clientVersion
    : null
}

/** Placeholder versions (orcad's 0.0.0-dev) say nothing about the release a server runs. */
export function isComparableAppVersion(version: string | null | undefined): version is string {
  return (
    typeof version === 'string' &&
    isValidAppVersion(version) &&
    !/^v?0\.0\.0(?![.\d])/.test(version.trim())
  )
}

export type RemoteServerParity = 'older' | 'equal' | 'newer' | 'unknown'

/** How the server's version compares with this app's; all an unverified row can claim. */
export function getRemoteServerParity(entry: {
  currentVersion: string | null
  clientVersion?: string | null
}): RemoteServerParity {
  const { currentVersion, clientVersion } = entry
  if (!isComparableAppVersion(currentVersion) || !isComparableAppVersion(clientVersion)) {
    return 'unknown'
  }
  const order = compareAppVersions(currentVersion, clientVersion)
  return order < 0 ? 'older' : order > 0 ? 'newer' : 'equal'
}

/** The server's own "nothing to offer" answer, keeping any delay hold exactly as reported. */
export function noOfferReport(status: UpdateStatus): RemoteServerHostReport {
  return status.state === 'not-available' && status.delayedUpdate
    ? {
        kind: 'held',
        version: status.delayedUpdate.version,
        availableAt: status.delayedUpdate.availableAt
      }
    : { kind: 'no-offer' }
}
