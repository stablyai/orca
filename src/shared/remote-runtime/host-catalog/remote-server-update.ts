import type { UpdateStatus } from '../../updater/update-status-types'

export const REMOTE_SERVER_UPDATE_CAPABILITY = 'updater.remote-control.v1' as const
// The host lets phones call updater.*; older hosts refuse phones them. Automatic installs still need both.
export const REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY = 'updater.mobile.v1' as const
// The host accepts targetTag on updater.check and verifies expectedVersion atomically on updater.install.
export const REMOTE_SERVER_UPDATE_PINNED_CAPABILITY = 'updater.pinned-version.v1' as const

export type RemoteServerUpdateInstallMode =
  | 'interactive'
  | 'supervised-headless-serve'
  | 'unsupported-headless-serve'

export type RemoteServerUpdateDistribution = {
  kind: 'app' | 'server'
  arch: string
}

export type RemoteServerUpdateSupport = {
  installMode: RemoteServerUpdateInstallMode
  automatic: boolean
  reason:
    | 'available'
    | 'manual-service-update-required'
    | 'unpackaged-build'
    | 'updater-unavailable'
    | 'pinned-update-unsupported'
    | 'updates-disabled-by-policy'
    | 'disabled-by-host-policy'
  distribution?: RemoteServerUpdateDistribution
  /** Set by current orcad builds that cannot update remotely (arm64, Bun, AppImage, unwritable store). */
  manualOnly?: true
}

/** Only the server program restarts itself onto an update; an installed app serving as a host takes
 *  one on request. Every release that updates itself sends its distribution. */
export function canServerUpdateItself(support: RemoteServerUpdateSupport | undefined): boolean {
  return support?.automatic === true && support.distribution?.kind === 'server'
}

export type RemoteServerUpdateInstallOptions = {
  expectedVersion?: string
}

/** The pinned-install check every host applies: a supplied version must be both the offered and the staged one. */
export function assertExpectedRemoteUpdateVersion(
  expectedVersion: string | undefined,
  targetVersion: string | undefined,
  pendingVersion: string | null | undefined
): void {
  if (expectedVersion === undefined) {
    return
  }
  const expected = expectedVersion.trim()
  if (!expected || targetVersion !== expected || pendingVersion !== expected) {
    throw new Error('remote_update_version_mismatch')
  }
}

export type RemoteServerUpdaterSnapshot = {
  appVersion: string
  runtimeId: string
  support: RemoteServerUpdateSupport
  status: UpdateStatus
  /** Exact version pinned by updater.check({ targetTag }); callers verify download/install stay on it. */
  pinnedVersion?: string
  /** Advertised by hosts that honor targetTag + expectedVersion so updater.getStatus can be policy-gated statelessly. */
  pinnedVersionSupported?: true
}

export type RemoteServerUpdateInstallResult = {
  accepted: true
  fromVersion: string
  targetVersion: string
  runtimeId: string
}

/** What restarting this host for an update would stop; its other agents and terminals keep running. */
export type RemoteServerUpdateRestartImpact = {
  /** Chats whose agent runs inside the app (always on Windows) or is still starting; each offers a resume afterwards. */
  chats: RemoteServerUpdateStoppedChat[]
  /** `terminal.list` ptyIds the terminal daemon doesn't hold, including spawns in flight; their shells end. */
  terminalPtyIds: string[]
  /** Plain SSH terminals open or opening; they are not in `terminal.list` and quit ends them. Absent from older hosts. */
  plainSshTerminals?: RemoteServerUpdateStoppedSshTerminal[]
}

export type RemoteServerUpdateStoppedSshTerminal = {
  targetId: string
  /** The saved SSH host's name; null when the host is gone from the list. */
  label: string | null
}

export type RemoteServerUpdateStoppedChat = {
  sessionId: string
  agent: string | null
  worktreeId: string | null
  /** The name the chat's tab shows; null until it has one. */
  title: string | null
}
