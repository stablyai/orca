import { getVersionChannel, hasDedicatedReleaseRepo } from './release-channel'

/** Update manifests carry it as `vendor.daemonProtocolVersion` (electron-builder `releaseInfo.vendor`). */
export function readManifestDaemonProtocolVersion(manifest: unknown): number | null {
  if (!manifest || typeof manifest !== 'object' || !('vendor' in manifest)) {
    return null
  }
  const vendor = manifest.vendor
  if (!vendor || typeof vendor !== 'object' || !('daemonProtocolVersion' in vendor)) {
    return null
  }
  const value = vendor.daemonProtocolVersion
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export type DaemonProtocolTransition = {
  runningVersion: string
  runningProtocol: number
  targetVersion: string
  /** Null when the manifest predates the field. */
  targetProtocol: number | null
}

/** True when installing the target would put an older daemon protocol in front of kept terminals and chats. */
export function isDaemonProtocolDowngrade(transition: DaemonProtocolTransition): boolean {
  const { runningVersion, runningProtocol, targetProtocol } = transition
  if (targetProtocol !== null) {
    return targetProtocol < runningProtocol
  }
  // Why: dev builds come from main, so a same-numbered release cut earlier ranks newer by semver yet has an older protocol.
  // Stable/rc lines only move forward, and older picks are explicit rollbacks the release picker already allowed.
  const runningChannel = getVersionChannel(runningVersion)
  return runningChannel === null || hasDedicatedReleaseRepo(runningChannel)
}

export function daemonProtocolDowngradeError(transition: DaemonProtocolTransition): string | null {
  if (!isDaemonProtocolDowngrade(transition)) {
    return null
  }
  return 'This build may run an older terminal service than this copy of Orca, so installing it here could cut off your open terminals and chats. To use it anyway, close your terminals and chats, quit Orca, and install it manually from its release page.'
}
