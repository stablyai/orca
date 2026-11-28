import {
  compareAppVersions,
  isPerfReleaseBuildVersion,
  isPrereleaseAppVersion,
  isValidAppVersion
} from '../../app-lifecycle/identity/app-version'
import type { UpdateCheckOptions, UpdateStatus } from '../../updater/update-status-types'
import { UPDATER_FAILURE_COPY } from '../../updater/updater-failure-copy'
import type {
  RemoteServerCheckChannel,
  RemoteServerHostReport,
  RemoteServerUpdatePhase
} from './remote-server-update-entry'

export type RemoteServerParity = 'older' | 'equal' | 'newer' | 'unknown'

/** Placeholder versions (orcad's 0.0.0-dev) say nothing about the release a server runs. */
function isKnownVersion(version: string | null | undefined): version is string {
  return (
    typeof version === 'string' &&
    isValidAppVersion(version) &&
    !/^v?0\.0\.0(?![.\d])/.test(version.trim())
  )
}

/** How the server's version compares with this app's; the only thing an unchecked row can claim. */
export function getRemoteServerParity(entry: {
  currentVersion: string | null
  clientVersion?: string | null
}): RemoteServerParity {
  const { currentVersion, clientVersion } = entry
  if (!isKnownVersion(currentVersion) || !isKnownVersion(clientVersion)) {
    return 'unknown'
  }
  const order = compareAppVersions(currentVersion, clientVersion)
  return order < 0 ? 'older' : order > 0 ? 'newer' : 'equal'
}

/** Adds this app's own channel, so a check can say whether the server could reach this version. */
export function withClientChannel(
  options: UpdateCheckOptions,
  clientVersion: string
): UpdateCheckOptions {
  return {
    includePrerelease: Boolean(options.includePrerelease) || isPrereleaseAppVersion(clientVersion),
    includePerfPrerelease:
      Boolean(options.includePerfPrerelease) || isPerfReleaseBuildVersion(clientVersion)
  }
}

export function getCheckChannel(options: UpdateCheckOptions): RemoteServerCheckChannel {
  return options.includePerfPrerelease ? 'perf' : options.includePrerelease ? 'rc' : 'stable'
}

/** Mirrors the server's release filter: perf checks offer only perf builds, RC never perf ones. */
export function checkChannelCovers(channel: RemoteServerCheckChannel, version: string): boolean {
  if (channel === 'perf' || isPerfReleaseBuildVersion(version)) {
    return channel === 'perf' && isPerfReleaseBuildVersion(version)
  }
  return channel === 'rc' || !isPrereleaseAppVersion(version)
}

/** A refusal is the server's policy, not a failure to retry; older servers omit the code. */
export function isRefusedCheckStatus(status: Extract<UpdateStatus, { state: 'error' }>): boolean {
  return (
    status.messageCode === 'teamUpdatePolicy' ||
    status.message === UPDATER_FAILURE_COPY.teamUpdatePolicy
  )
}

export type RemoteServerCheckOutcome = {
  phase: RemoteServerUpdatePhase
  targetVersion: string | null
  hostReport: RemoteServerHostReport
}

/** One place turns a settled check into a row; only a fresh offer enables Update. */
export function classifyRemoteServerCheck(
  status: UpdateStatus,
  channel: RemoteServerCheckChannel,
  versions: { currentVersion: string | null; clientVersion: string }
): RemoteServerCheckOutcome {
  if (
    status.state === 'available' ||
    status.state === 'downloading' ||
    status.state === 'downloaded'
  ) {
    const installing = status.state === 'downloaded' && status.installing === true
    return {
      phase: installing ? 'unverified' : 'available',
      targetVersion: status.version,
      hostReport: {
        kind: 'offer',
        state: status.state,
        version: status.version,
        ...(status.state === 'downloading' ? { percent: status.percent } : {}),
        ...(installing ? { installing } : {})
      }
    }
  }
  if (status.state === 'not-available' && status.delayedUpdate) {
    const { version, availableAt } = status.delayedUpdate
    return {
      phase: 'unverified',
      targetVersion: null,
      hostReport: { kind: 'held', version, availableAt }
    }
  }
  if (status.state === 'not-available' && status.unsupportedSystemUpdate) {
    return {
      phase: 'unverified',
      targetVersion: null,
      hostReport: { kind: 'unsupported-system', ...status.unsupportedSystemUpdate }
    }
  }
  if (status.state === 'not-available') {
    const coversClient = checkChannelCovers(channel, versions.clientVersion)
    const current = coversClient && getRemoteServerParity(versions) === 'equal'
    return {
      phase: current ? 'current' : 'unverified',
      targetVersion: null,
      hostReport: { kind: 'none', channel, coversClient }
    }
  }
  // Idle, checking or a stale state: the server did not run this request's check.
  return { phase: 'unverified', targetVersion: null, hostReport: { kind: 'not-run' } }
}
