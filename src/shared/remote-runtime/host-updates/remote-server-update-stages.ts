import {
  hasReachedAppVersion,
  isPerfPrereleaseAppVersion,
  isPrereleaseAppVersion,
  isValidAppVersion
} from '../../app-lifecycle/identity/app-version'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot
} from '../host-catalog/remote-server-update'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import {
  DEFAULT_REMOTE_SERVER_UPDATE_TIMING,
  describeRemoteServerUpdateError,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateRunOptions,
  type RemoteServerUpdateTiming,
  type RemoteServerUpdateTransport
} from './remote-server-update-entry'
import {
  waitForReplacementRuntime,
  type RemoteServerRuntimeIdentity
} from './remote-server-restart-wait'
import {
  pollRemoteServerUpdater,
  RemoteServerUpdaterStatusError
} from './remote-server-updater-polling'

/** What the stages need: an id-and-version status read is enough to see the replacement process. */
export type RemoteServerUpdateStageTransport = Omit<
  RemoteServerUpdateTransport,
  'getRuntimeStatus'
> & {
  getRuntimeStatus: (
    environmentId: string,
    timeoutMs?: number,
    options?: { force?: true }
  ) => Promise<
    RemoteServerRuntimeIdentity & Partial<Pick<RuntimeStatus, 'liveTabCount' | 'liveLeafCount'>>
  >
}

const normalizeRuntimeId = (runtimeId: string | null | undefined): string | null => {
  const trimmed = runtimeId?.trim()
  return trimmed ? trimmed : null
}

export const assertMatchingRemoteRuntimeId = (
  expectedRuntimeId: string | null,
  actualRuntimeId: string | null | undefined
): void => {
  if (!expectedRuntimeId) {
    return
  }
  const actual = normalizeRuntimeId(actualRuntimeId)
  if (actual && actual !== expectedRuntimeId) {
    throw new Error('remote_update_runtime_changed')
  }
}

const failedEntry = (
  entry: RemoteServerUpdateEntry,
  transport: RemoteServerUpdateStageTransport,
  error: unknown
): RemoteServerUpdateEntry => ({
  ...entry,
  phase: 'failed',
  progress: null,
  error: describeRemoteServerUpdateError(transport, error)
})

/**
 * Brings the host's update to downloaded, ready for a restart only the caller asks for. `from` is
 * the updater as the caller last read it: an offered, downloading or downloaded update is followed
 * from there instead of checking again, which could replace the version the user is looking at.
 */
export async function downloadRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: RemoteServerUpdateStageTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: RemoteServerUpdateRunOptions & {
    from?: RemoteServerUpdaterSnapshot
    /** Fresh status snapshot already read by the caller for runtime fencing without resuming. */
    checkedStatus?: RemoteServerUpdaterSnapshot
  } = {}
): Promise<RemoteServerUpdateEntry> {
  const timing = options.timing ?? DEFAULT_REMOTE_SERVER_UPDATE_TIMING
  const expectedRuntimeId = normalizeRuntimeId(entry.runtimeId)
  let next: RemoteServerUpdateEntry = {
    ...entry,
    phase: 'checking-update',
    progress: null,
    error: null
  }
  try {
    let from = options.from
    if (expectedRuntimeId && !transport.fencesRuntimeId) {
      // Fence stale Update/Retry against a host that restarted since this row was checked.
      const current =
        from ?? options.checkedStatus ?? (await transport.getUpdaterStatus(entry.environmentId))
      assertMatchingRemoteRuntimeId(expectedRuntimeId, current.runtimeId)
    }
    let pinnedVersion: string | null = null
    const resumable =
      from?.status.state === 'available' ||
      from?.status.state === 'downloading' ||
      from?.status.state === 'downloaded'
    if (!from || !resumable) {
      onProgress(next)
      const targetTag =
        from?.pinnedVersionSupported &&
        entry.targetVersion !== null &&
        isValidAppVersion(entry.targetVersion)
          ? `v${entry.targetVersion.replace(/^v/i, '')}`
          : undefined
      const inferredCheckOptions = {
        includePrerelease:
          entry.targetVersion !== null && isPrereleaseAppVersion(entry.targetVersion),
        includePerfPrerelease:
          entry.targetVersion !== null && isPerfPrereleaseAppVersion(entry.targetVersion),
        ...(targetTag ? { targetTag } : {})
      }
      const first = await transport.check(
        entry.environmentId,
        options.checkOptions ?? inferredCheckOptions
      )
      assertMatchingRemoteRuntimeId(expectedRuntimeId, first.runtimeId)
      if (first.status.state === 'error') {
        throw new RemoteServerUpdaterStatusError(first.status)
      }
      pinnedVersion =
        first.pinnedVersion?.trim() ||
        (first.status.state === 'available' ? first.status.version : null)
      from =
        first.status.state === 'checking'
          ? await pollRemoteServerUpdater(
              entry.environmentId,
              transport,
              timing,
              (snapshot) => snapshot.status.state !== 'checking',
              (snapshot) => assertMatchingRemoteRuntimeId(expectedRuntimeId, snapshot.runtimeId)
            )
          : first
      assertMatchingRemoteRuntimeId(expectedRuntimeId, from.runtimeId)
      if (from.status.state === 'not-available') {
        const status = await transport.getRuntimeStatus(entry.environmentId, 10_000)
        const currentVersion = status.appVersion?.trim() ?? ''
        if (!hasReachedAppVersion(currentVersion, entry.targetVersion)) {
          throw new Error(
            from.status.delayedUpdate
              ? 'remote_update_policy_blocked'
              : 'remote_update_requested_version_unavailable'
          )
        }
        next = {
          ...next,
          phase: 'current',
          currentVersion,
          runtimeId: status.runtimeId
        }
        onProgress(next)
        return next
      }
      if (
        from.status.state !== 'available' &&
        from.status.state !== 'downloading' &&
        from.status.state !== 'downloaded'
      ) {
        throw new Error('remote_update_status_unavailable')
      }
      // A retry confirms the failed release, even if the feed now offers another one.
      const retryVersion = entry.phase === 'failed' ? entry.targetVersion : null
      if (
        (pinnedVersion && from.status.version !== pinnedVersion) ||
        (retryVersion && from.status.version !== retryVersion)
      ) {
        next = { ...next, needsRecheck: true }
        throw new Error('remote_update_version_mismatch')
      }
    }
    const offered = from.status
    if (offered.state === 'downloaded') {
      return { ...next, phase: 'downloaded', targetVersion: offered.version }
    }
    if (offered.state !== 'available' && offered.state !== 'downloading') {
      throw new Error('remote_update_status_unavailable')
    }
    const expectedVersion = pinnedVersion ?? offered.version
    if (offered.version !== expectedVersion) {
      throw new Error('remote_update_version_mismatch')
    }
    next = {
      ...next,
      phase: 'downloading',
      targetVersion: expectedVersion,
      progress: offered.state === 'downloading' ? offered.percent : 0
    }
    onProgress(next)
    if (offered.state === 'available') {
      const started = await transport.download(entry.environmentId)
      assertMatchingRemoteRuntimeId(expectedRuntimeId, started?.runtimeId)
    }
    const downloaded = await pollRemoteServerUpdater(
      entry.environmentId,
      transport,
      timing,
      (snapshot) => snapshot.status.state === 'downloaded',
      (snapshot) => {
        assertMatchingRemoteRuntimeId(expectedRuntimeId, snapshot.runtimeId)
        // A stalled download is polled every tick; only a new percent is news.
        if (snapshot.status.state === 'downloading' && snapshot.status.percent !== next.progress) {
          next = { ...next, progress: snapshot.status.percent }
          onProgress(next)
        }
      }
    )
    if (downloaded.status.state !== 'downloaded') {
      throw new Error('remote_update_download_incomplete')
    }
    if (downloaded.status.version !== expectedVersion) {
      throw new Error('remote_update_version_mismatch')
    }
    return {
      ...next,
      phase: 'downloaded',
      targetVersion: expectedVersion,
      progress: null
    }
  } catch (error) {
    next = failedEntry(next, transport, error)
    onProgress(next)
    return next
  }
}

/**
 * Restarts the host onto its downloaded update and waits for the replacement process. With
 * `install` it only waits again, for a restart already asked for (e.g. after "hasn't come back").
 */
export async function installRemoteServerUpdate(
  entry: RemoteServerUpdateEntry,
  transport: RemoteServerUpdateStageTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: { timing?: RemoteServerUpdateTiming; install?: RemoteServerUpdateInstallResult } = {}
): Promise<RemoteServerUpdateEntry> {
  const timing = options.timing ?? DEFAULT_REMOTE_SERVER_UPDATE_TIMING
  const expectedRuntimeId = normalizeRuntimeId(entry.runtimeId)
  let next: RemoteServerUpdateEntry = { ...entry, error: null }
  try {
    if (!options.install && expectedRuntimeId && !transport.fencesRuntimeId) {
      const current = await transport.getUpdaterStatus(entry.environmentId)
      assertMatchingRemoteRuntimeId(expectedRuntimeId, current.runtimeId)
    }
    const expectedVersion = entry.targetVersion?.trim() || undefined
    const install =
      options.install ??
      (await transport.install(
        entry.environmentId,
        expectedVersion ? { expectedVersion } : undefined
      ))
    next = {
      ...next,
      phase: 'restarting',
      targetVersion: install.targetVersion,
      progress: null,
      install
    }
    onProgress(next)
    const { runtime: replacement, failure } = await waitForReplacementRuntime(
      entry.environmentId,
      transport,
      install,
      timing
    )
    next = {
      ...next,
      phase: failure ? 'failed' : 'updated',
      error: failure ? describeRemoteServerUpdateError(transport, failure) : null,
      currentVersion: replacement.appVersion?.trim() || next.currentVersion,
      runtimeId: normalizeRuntimeId(replacement.runtimeId) ?? next.runtimeId,
      liveTabCount: replacement.liveTabCount ?? next.liveTabCount,
      liveLeafCount: replacement.liveLeafCount ?? next.liveLeafCount
    }
    onProgress(next)
    return next
  } catch (error) {
    next = failedEntry(next, transport, error)
    onProgress(next)
    return next
  }
}
