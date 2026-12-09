import { compareAppVersions, isValidAppVersion } from '../../app-lifecycle/identity/app-version'

/** Whether the remote host runs an older Orca version than this client. */
export function isRemoteServerOlderThanClientVersion(
  hostVersion: string | null | undefined,
  clientVersion: string | null | undefined
): boolean {
  const currentVersion = hostVersion?.trim() || null
  const localVersion = clientVersion?.trim() || null
  return (
    currentVersion !== null &&
    localVersion !== null &&
    isValidAppVersion(currentVersion) &&
    isValidAppVersion(localVersion) &&
    compareAppVersions(currentVersion, localVersion) < 0
  )
}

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

export type RemoteServerParity = 'older' | 'equal' | 'newer' | 'unknown'

/** How the server's version compares with this app's; a version match is not proof of "up to date". */
export function getRemoteServerParity(entry: {
  currentVersion: string | null
  clientVersion?: string | null
}): RemoteServerParity {
  const currentVersion = entry.currentVersion?.trim()
  const clientVersion = entry.clientVersion?.trim()
  if (
    !currentVersion ||
    !clientVersion ||
    !isValidAppVersion(currentVersion) ||
    !isValidAppVersion(clientVersion)
  ) {
    return 'unknown'
  }
  const order = compareAppVersions(currentVersion, clientVersion)
  return order < 0 ? 'older' : order > 0 ? 'newer' : 'equal'
}
