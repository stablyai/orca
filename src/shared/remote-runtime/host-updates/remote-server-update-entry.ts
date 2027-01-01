import type {
  RemoteServerUpdateInstallOptions,
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../host-catalog/remote-server-update'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type {
  OrcadManagedDeferral,
  OrcadManagedDeployResult,
  OrcadManagedPastLiveTerminals,
  OrcadManagedRuntimeStatus
} from '../orcad-lifecycle/orcad-managed-runtime'
import type { UpdateCheckOptions } from '../../updater/update-status-types'
import { errorMessage } from '../../errors/error-message'

export type RemoteServerUpdatePhase =
  | 'checking'
  | 'available'
  | 'current'
  | 'manual'
  | 'offline'
  | 'queued'
  | 'checking-update'
  | 'downloading'
  /** Ready to restart; only the staged API stops here, the full run goes straight on. */
  | 'downloaded'
  | 'restarting'
  | 'updated'
  | 'failed'
  /** Refused only until no chat moves there; `error` says so. */
  | 'waiting'

export type RemoteServerUpdateEntry = {
  environmentId: string
  name: string
  phase: RemoteServerUpdatePhase
  currentVersion: string | null
  targetVersion: string | null
  progress: number | null
  runtimeId: string | null
  liveTabCount: number
  liveLeafCount: number
  support: RemoteServerUpdateSupport | null
  error: string | null
  /** This desktop updates it over SSH, not through the host's own updater. */
  managedOverSsh?: boolean
  /** True when the paired host reported Linux with no Electron desktop window (headless orcad). */
  isLinuxOrcad?: boolean
  serverTooOld?: boolean
  /** This app's version when it was compared; read through getRemoteServerNewerThanClientVersion. */
  clientVersion?: string | null
  /** The restart the host accepted, so a client can wait for it again. */
  install?: RemoteServerUpdateInstallResult
  /** True when a stale-runtime refusal requires a fresh check before retrying download. */
  needsRecheck?: boolean
  /** The SSH check failed, so an update was never offered; a run must check again first. */
  managedCheckFailed?: true
  /** Only this row's Update anyway confirms a handoff warning, never Update all. */
  updateAnyway?: OrcadManagedPastLiveTerminals
}

/** Rows whose own button starts an update or tries it again. */
export const isRemoteServerUpdatable = ({ phase }: RemoteServerUpdateEntry): boolean =>
  phase === 'available' || phase === 'failed' || phase === 'waiting'

/** Rows Update all runs: not held for the user's Update anyway. */
export const isRemoteServerBatchUpdatable = (entry: RemoteServerUpdateEntry): boolean =>
  isRemoteServerUpdatable(entry) && !entry.updateAnyway

export type RemoteServerUpdateTransport = {
  getRuntimeStatus: (
    environmentId: string,
    timeoutMs?: number,
    options?: { force?: true }
  ) => Promise<RuntimeStatus>
  getUpdaterStatus: (
    environmentId: string,
    timeoutMs?: number
  ) => Promise<RemoteServerUpdaterSnapshot>
  check: (
    environmentId: string,
    options: UpdateCheckOptions
  ) => Promise<RemoteServerUpdaterSnapshot>
  download: (environmentId: string) => Promise<RemoteServerUpdaterSnapshot>
  install: (
    environmentId: string,
    options?: RemoteServerUpdateInstallOptions
  ) => Promise<RemoteServerUpdateInstallResult>
  wait: (milliseconds: number) => Promise<void>
  now?: () => number
  /** Words a failure for this client's UI; defaults to the raw error message. */
  describeError?: (error: unknown) => string
  /** True when check/download/install already enforce entry.runtimeId at the transport layer. */
  fencesRuntimeId?: boolean
  /** Servers this desktop runs over SSH; absent on clients that can't manage SSH hosts. */
  getManagedStatus?: (environmentId: string) => Promise<OrcadManagedRuntimeStatus>
  updateManaged?: (
    environmentId: string,
    pastLiveTerminals?: OrcadManagedPastLiveTerminals
  ) => Promise<OrcadManagedDeployResult>
  /** Words a managed update that did not go through; `held` when Update anyway can pass it. */
  describeManagedOutcome?: (result: OrcadManagedDeferral, held: boolean) => string
}

/** A failure in the client's words, else the raw error message. */
export const describeRemoteServerUpdateError = (
  transport: Pick<RemoteServerUpdateTransport, 'describeError'>,
  error: unknown
): string => transport.describeError?.(error) ?? errorMessage(error)

export type RemoteServerUpdateTiming = {
  operationTimeoutMs: number
  reconnectTimeoutMs: number
  pollIntervalMs: number
}

export const DEFAULT_REMOTE_SERVER_UPDATE_TIMING: RemoteServerUpdateTiming = {
  operationTimeoutMs: 10 * 60 * 1000,
  reconnectTimeoutMs: 3 * 60 * 1000,
  pollIntervalMs: 500
}

export type RemoteServerUpdateRunOptions = {
  checkOptions?: UpdateCheckOptions
  timing?: RemoteServerUpdateTiming
  /** The row's Update anyway confirmation; Update all never passes it. */
  pastLiveTerminals?: OrcadManagedPastLiveTerminals
}
