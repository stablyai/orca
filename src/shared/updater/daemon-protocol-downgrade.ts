import { compareAppVersions } from '../app-lifecycle/identity/app-version'
import { getVersionChannel, hasDedicatedReleaseRepo } from './release-channel'

/** Update manifests carry it as `vendor.daemonProtocolVersion` (electron-builder `releaseInfo.vendor`). */
export function readManifestDaemonProtocolVersion(manifest: unknown): number | null {
  if (!manifest || typeof manifest !== 'object') {
    return null
  }
  const vendor = (manifest as { vendor?: unknown }).vendor
  if (!vendor || typeof vendor !== 'object') {
    return null
  }
  const value = (vendor as { daemonProtocolVersion?: unknown }).daemonProtocolVersion
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null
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
  const { runningVersion, runningProtocol, targetVersion, targetProtocol } = transition
  if (targetProtocol !== null) {
    return targetProtocol < runningProtocol
  }
  // Why: dev builds come from main, so a same-numbered release cut earlier ranks newer by semver yet has an older protocol.
  const runningChannel = getVersionChannel(runningVersion)
  if (runningChannel === null || hasDedicatedReleaseRepo(runningChannel)) {
    return true
  }
  return compareAppVersions(targetVersion, runningVersion) < 0
}

export function daemonProtocolDowngradeError(transition: DaemonProtocolTransition): string | null {
  if (!isDaemonProtocolDowngrade(transition)) {
    return null
  }
  return 'This build runs an older terminal service than this copy of Orca, so installing it here would cut off your open terminals and chats. To use it anyway, quit Orca and install it manually from its release page.'
}
