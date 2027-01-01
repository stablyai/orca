/** Desktop-only WSL host IPC; never part of the wire protocol. */
import type {
  WslHostFailedStep,
  WslHostFailureReason,
  WslSharedServerKind,
  WslHostHang,
  WslHostWslError
} from './wsl-host-failure-reason'
import type { WslHostCopyParams } from './wsl-host-failure-copy'
import type { OrcadManagedPastLiveTerminals } from '../orcad-lifecycle/orcad-managed-runtime'

export const WSL_HOST_STATUS_CHANNEL = 'wslHosts:statusChanged'
/** Main's capability changed mid-run, such as a live policy block stopping new work. */
export const WSL_HOST_CAPABILITY_CHANNEL = 'wslHosts:capabilityChanged'
/** What an in-flight Add waits for, before the host has a status of its own. */
export const WSL_HOST_ADD_PROGRESS_CHANNEL = 'wslHosts:addProgress'

/** The launch step an Add's connect is on; deploy can't tell a fresh install from a no-op one, so both read as installing. */
export type WslHostAddStage = 'starting-distro' | 'installing-server' | 'connecting'

/** `detail` is null once the Add no longer waits on anything it can name. */
export type WslHostAddProgress = {
  distro: string
  /** Absent from older mains. */
  stage?: WslHostAddStage
  detail: string | null
  detailCode?: string
  detailParams?: WslHostCopyParams
}

export type WslHostDistro = {
  name: string
  /** 'unverifiable': WSL's running list couldn't be read, so Orca can't say. */
  state: 'running' | 'stopped' | 'unverifiable'
  /** WSL 1 runs no Linux kernel, so it cannot host orcad; null when the registry did not say. */
  version: 1 | 2 | null
  environmentId: string | null
}

export type WslHostConnectionState =
  | 'connecting'
  | 'ready'
  | 'reconnecting'
  | 'distro-stopped'
  | 'unverifiable'
  | 'idle'
  | 'failed'
  | 'closed'

export type WslHostStatus = {
  environmentId: string
  distro: string
  state: WslHostConnectionState
  /** A person's request is starting the stopped distro; absent when nobody asked, and from older mains. */
  startingForUser?: true
  /** The last start a person asked for failed; stays through later states until the next one, or Ready. */
  startFailedForUser?: true
  /** Why it failed or is unverifiable, in the main process's words. */
  detail: string | null
  /** `detail`'s WSL_HOST_STATUS_DETAIL_COPY code; absent when `detail` is verbatim diagnostic text. */
  detailCode?: string
  detailParams?: WslHostCopyParams
  /** An app update the running server waits to take (e.g. live terminals); Update/Force retry it. */
  deferredUpdate?: WslHostDeferredUpdate | null
  /** Failed because Orca couldn't tell whether an earlier server stopped: offer to set its files aside. */
  leftoverServerFiles?: boolean
  /** A Remove that could not prove the server stopped; `detail` says why. Remove retries it. */
  removalPending?: boolean
}

/**
 * An explicit Update retries a skipped build behind the terminal census; Force also passes it.
 * Restart-as-WSL-host ends the server's terminals, then starts it again as a WSL host.
 */
export type WslHostConnectIntent = WslHostUpdateIntent | 'restart-as-wsl-host'
export type WslHostUpdateIntent = 'update' | 'force'

/**
 * The distro's server was started some other way (usually by an SSH host), without the WSL host
 * marker, and terminals keep it from restarting on its own. It cannot take moved projects.
 */
export const ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE = 'orcad_not_started_as_wsl_host'

/**
 * A WSL host started the server without the distro's registry id (Windows did not answer in time),
 * or with an earlier distro's, and terminals keep it from restarting. It refuses every move.
 */
export const ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE = 'orcad_distro_id_unproven'

/** Deferrals whose host row offers Restart as WSL host; an update would not help. */
export function isWslHostRestartDeferral(code: string | undefined): boolean {
  return (
    code === ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE ||
    code === ORCAD_DISTRO_ID_UNPROVEN_DEFERRAL_CODE
  )
}

/** WSL and SSH use the same build pin and scope for an explicit update. */
export type WslHostPastLiveTerminals = OrcadManagedPastLiveTerminals

/** A host a newer Orca runs refused this build: only Force (or updating Orca) changes that. */
export const ORCAD_HOST_NEWER_DEFERRAL_CODE = 'orcad_host_newer'

/** A project move to the host runs on this desktop; the update waits for it to finish. */
export const ORCAD_UPDATE_WSL_MOVE_RUNNING_CODE = 'orcad_update_wsl_move_running'

export type WslHostDeferredUpdate = {
  candidateVersion: string
  /** The update planner's deferral code, as Managed servers reports it. */
  code: string
  reason: string
  /** False when forcing cannot make the update safe (e.g. it would strand terminals). */
  forceable: boolean
  /** The build the deferral was decided over; Update anyway is pinned to it. Absent from older mains. */
  incumbentVersion?: string | null
  firstBlockingChatTitle?: string
  /** Its census ruled out chat interruptions when passing live terminals. */
  countedNoChats?: true
  /** The incumbent server is proven stopped and could not restart; only a kept daemon may hold terminals (#52171). */
  incumbentStopped?: true
}

export type WslHostCapability = {
  /** False when the packaged orcad template is missing, so no WSL host can deploy or connect. */
  serverFiles: boolean
  /** False in serve-only or after a live policy block: saved hosts work, but nothing is added or moved. Absent from older mains. */
  acceptsNewWork?: boolean
  /** Stage 2 (the code's rollout, or a cached policy): bridge projects move on their own. Absent from older mains, so off. */
  autoMovesBridgeProjects?: boolean
  /** The bridge's end state (the code's rollout, or a cached policy): local `\\wsl.localhost` projects are offline. Absent from older mains, so off. */
  bridgeOffline?: boolean
}

/**
 * What removing a host left behind in its distro, in the census vocabulary: `live` when something
 * is proven still running, `unverifiable` when Orca could not tell. `kept`: the host stays
 * listed with its stop pending, so Remove can retry; older mains removed it anyway.
 */
export type WslHostServerStop =
  /** `keptForOtherDesktops`: another Orca shares the server, so only this desktop let go of it. */
  | { stopped: true; keptForOtherDesktops?: string[] }
  | {
      stopped: false
      reason: string
      /** `reason`'s WSL_HOST_STATUS_DETAIL_COPY code, when it is one coded sentence. */
      reasonCode?: string
      reasonParams?: WslHostCopyParams
      verdict?: 'live' | 'unverifiable'
      kept?: boolean
      /** Removed anyway (a repeated Remove, or forget): its server may still run in the distro. */
      forgotten?: boolean
    }

export type WslHostAddFailureKind =
  | 'unsupported-wsl1'
  /** Its platform, libc or loader can't run Orca's server (e.g. NixOS, musl without libstdc++). */
  | 'unsupported-distro'
  | 'distro-stopped'
  | 'already-added'
  | 'ssh-managed'
  | 'deferred'
  | 'disabled'
  | 'server-files-missing'
  | 'failed'

export type WslHostAddResult =
  | { ok: true; environmentId: string }
  | {
      ok: false
      kind: WslHostAddFailureKind
      message: string
      /** `message`'s WSL_HOST_ADD_REFUSAL_COPY code; absent when `message` is verbatim error text. */
      errorCode?: string
      errorParams?: WslHostCopyParams
      /** Why the connect failed, for telemetry. */
      failureReason?: WslHostFailureReason
      failedStep?: WslHostFailedStep
      hang?: WslHostHang
      wslError?: WslHostWslError
      /** Only with `ssh-managed`, for telemetry. */
      sharedServer?: WslSharedServerKind
      /** The full error behind a coded `message`, for Details and Copy. */
      failureDetail?: string
      /** As WslHostStatus's: adding again with `setAsideLeftovers` may get past it. */
      leftoverServerFiles?: boolean
    }

export function wslHostEnvironmentLabel(distro: string): string {
  return `${distro} (WSL)`
}
