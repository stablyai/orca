import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { OrcadTerminalCensus } from './orcad-terminal-census'
import type { OrcadMigrationBlocker } from '../../orcad-migration/orcad-migration-preflight'
import type { OrcadMigrationSourceCutoverPhase } from '../../orcad-migration/orcad-migration-source-cutover'
import type { OrcadDaemonRetirementVerdict } from './orcad-stop-request'
import type { SshManagedServerLinkedProject } from '../ssh/ssh-types'
import type { OrcadStaleLockEvidence } from './orcad-stale-lock-reclaim'

export const ORCAD_MANAGED_REMOTE_PORT = 6_768

/** Refused because terminals are, or may be, still running on the host. */
export type OrcadManagedRefusal = {
  outcome: 'refused'
  verdict: 'live' | 'unverifiable'
  code: string
  reason: string
  /** Only saved state blocks, which a confirmed "Move anyway" leaves on this desktop. */
  canLeaveBehind?: true
}

export type OrcadManagedDeferral = {
  outcome: 'deferred'
  candidateVersion: string
  code: string
  reason: string
  /** False when force cannot make the rejected lifecycle transition safe. */
  forceable?: boolean
  /** Counted live terminals Update anyway carries across; absent when uncounted. */
  liveTerminals?: number
  firstBlockingChatTitle?: string
}

/** Counted terminals the daemon carries across. */
export const ORCAD_UPDATE_TERMINALS_RUNNING_CODE = 'orcad_update_terminals_running'
/** The incumbent can hand back current chats but cannot pause new messages. */
export const ORCAD_UPDATE_LEGACY_CHATS_CODE = 'orcad_update_legacy_chats'

/** Deferrals over a census no daemon answered; force passes them only once the candidate proves no daemon is running. */
const ORCAD_UPDATE_UNCOUNTED_TERMINALS_CODES: ReadonlySet<string> = new Set([
  'orcad_update_terminal_census_unavailable',
  'orcad_update_daemon_protocol_unverifiable'
])

/** The host reported chats it could not safely carry through this restart. */
export const ORCAD_UPDATE_CHATS_RUNNING_CODE = 'orcad_update_chats_running'
/** The server did not count its chats (older builds don't), so passing live terminals may end some. */
export const ORCAD_UPDATE_CHATS_UNCOUNTED_CODE = 'orcad_update_chats_uncounted'

export function isOrcadUpdateChatsDeferral(code: string): boolean {
  return (
    code === ORCAD_UPDATE_CHATS_RUNNING_CODE ||
    code === ORCAD_UPDATE_CHATS_UNCOUNTED_CODE ||
    code === ORCAD_UPDATE_LEGACY_CHATS_CODE
  )
}

/** Forcing these may end terminals the server runs itself, so the user confirms that first. */
export function isOrcadUncountedTerminalsDeferral(code: string): boolean {
  return ORCAD_UPDATE_UNCOUNTED_TERMINALS_CODES.has(code)
}

/** The confirmation an Update anyway needs after a deferred update, or null when force cannot pass it. */
export function orcadUpdateAnywayConfirmation(
  result: { outcome: string } | OrcadManagedDeferral
): 'counted' | 'uncounted' | 'legacy-chats' | null {
  if (result.outcome !== 'deferred' || !('code' in result) || result.forceable !== true) {
    return null
  }
  if (result.code === ORCAD_UPDATE_TERMINALS_RUNNING_CODE) {
    return 'counted'
  }
  if (result.code === ORCAD_UPDATE_LEGACY_CHATS_CODE) {
    return 'legacy-chats'
  }
  return isOrcadUncountedTerminalsDeferral(result.code) ? 'uncounted' : null
}

/** Update anyway is bound to the confirmed incumbent and preserves normal version checks. */
export type OrcadManagedPastLiveTerminals = {
  incumbentVersion: string | null
  /** The terminal count was unknown; the user accepted that terminals the server runs itself end. */
  uncounted?: true
  /** Only a dedicated warning covers messages sent during a legacy chat handoff. */
  legacyChatHandoff?: true
}

export function orcadUpdateConsent(
  incumbentVersion: string | null,
  confirmation: NonNullable<ReturnType<typeof orcadUpdateAnywayConfirmation>>
): OrcadManagedPastLiveTerminals {
  switch (confirmation) {
    case 'legacy-chats':
      return { incumbentVersion, legacyChatHandoff: true }
    case 'uncounted':
      return { incumbentVersion, uncounted: true }
    case 'counted':
      return { incumbentVersion }
  }
}

export function readOrcadUpdateConsent(value: unknown): OrcadManagedPastLiveTerminals | undefined {
  if (!value || typeof value !== 'object' || !('incumbentVersion' in value)) {
    return undefined
  }
  const { incumbentVersion } = value
  const uncounted = 'uncounted' in value && value.uncounted === true
  const legacy = 'legacyChatHandoff' in value && value.legacyChatHandoff === true
  if (
    (typeof incumbentVersion !== 'string' && incumbentVersion !== null) ||
    (uncounted && legacy)
  ) {
    return undefined
  }
  return orcadUpdateConsent(
    incumbentVersion,
    legacy ? 'legacy-chats' : uncounted ? 'uncounted' : 'counted'
  )
}

export type OrcadManagedDeployResult =
  | {
      outcome: 'created' | 'updated' | 'already-current'
      environment: PublicKnownRuntimeEnvironment
      activeVersion: string
      forwardingRepairPending?: string
    }
  | OrcadManagedDeferral

export type OrcadManagedRollbackResult =
  | {
      outcome: 'rolled-back'
      environment: PublicKnownRuntimeEnvironment
      activeVersion: string
      discarded: string[]
    }
  | { outcome: 'refused' | 'failed'; code: string; reason: string }

/** A recovery that needs the operator to accept restoring a snapshot over changed state. */
export const ORCAD_RECOVERY_CHANGED_STATE_CODE = 'orcad_recovery_changed_state'

export type OrcadManagedRecoveryResult =
  | { outcome: 'none' }
  | { outcome: 'pending'; code: string; reason: string }
  | {
      outcome: 'recovered'
      resolution: 'committed' | 'restored-incumbent'
      activeVersion: string | null
      environment: PublicKnownRuntimeEnvironment
    }
  | OrcadManagedRefusal

/** Only a proven `exited` unlinks the server locally; anything less keeps it linked. */
export type OrcadManagedStopResult =
  | {
      outcome: 'unlinked'
      verdict: 'exited'
      environmentId: string
      sshTargetId: string
      stoppedVersion: string | null
      retirement: OrcadDaemonRetirementVerdict | null
    }
  | OrcadManagedRefusal

/** Refuse restart with live or unverifiable terminals: the daemon outlives orcad and retains its inherited environment. */
export type OrcadManagedRestartResult =
  | { outcome: 'restarted'; environmentId: string }
  | { outcome: 'terminals-running'; liveSessions: number | null; liveRelays?: number | null }
  | { outcome: 'not-restarted'; reason: string }

/** A dry run, or a confirmation pinned to the lock record that dry run showed. */
export type OrcadManagedStaleLockReclaimRequest =
  | { yes: false }
  | { yes: true; expectNonce: string }

/** `orcad --reclaim-stale-lock` run on a managed host's active slot (#32177). */
export type OrcadManagedStaleLockReclaimResult =
  | {
      status: 'none' | 'eligible' | 'refused'
      message: string
      lockPath: string
      evidence?: OrcadStaleLockEvidence
    }
  /** `notRestarted` says why the server did not start again once its lock was cleared. */
  | {
      status: 'reclaimed'
      environmentId: string
      message: string
      lockPath: string
      /** The record the reclaim acted on. */
      evidence?: OrcadStaleLockEvidence
      notRestarted?: string
    }
  /** No remote reclaim occurred. reclaimWithoutPin requires manual reclaim because the host cannot pin confirmation;
   * otherwise lockPath names the lock to delete manually. */
  | { status: 'unsupported'; message: string; lockPath?: string; reclaimWithoutPin?: true }
  /** The slot runs the command but gave no answer this client understands; nothing is known. */
  | { status: 'no-answer'; message: string }
  /** Another lifecycle step holds the host; nothing changed. */
  | { status: 'busy'; message: string }

/** Forget only unlinks this desktop; an unreachable server may still run, so its verdict remains unverifiable. */
export type OrcadManagedForgetResult =
  | {
      outcome: 'forgotten'
      verdict: 'unverifiable'
      environmentId: string
      /** Absent for a WSL host, which Orca reaches without SSH. */
      sshTargetId?: string
    }
  | OrcadManagedRefusal

export type OrcadManagedCancelStopResult =
  | { outcome: 'none' }
  /** The stop was withdrawn before orcad acted on it; the server keeps serving. */
  | { outcome: 'canceled'; activeVersion: string }
  /** orcad had already exited; finish with stop to unlink the server. */
  | { outcome: 'already-stopped' }
  | OrcadManagedRefusal

export type OrcadManagedUpdateOffer = {
  offerId: string
  sshTargetId: string
  sshTargetGeneration: number
  pairingRevision: number
  disconnectRevision: string
  incumbentVersion: string | null
  repairVersion?: string
}

export type OrcadManagedRuntimeStatus = {
  updateOffer?: OrcadManagedUpdateOffer
  environmentId: string
  sshTargetId: string
  activeVersion: string | null
  previousVersion: string | null
  activatedAt: string | null
  rollbackAvailable: boolean
  recovery:
    | {
        operation: 'activate'
        phase:
          | 'prepared'
          | 'stop-requested'
          | 'incumbent-stopped'
          | 'snapshot-captured'
          | 'candidate-ready'
        version: string
        startedAt: string
      }
    | {
        operation: 'rollback'
        phase:
          | 'prepared'
          | 'incumbent-stopped'
          | 'rescue-captured'
          | 'rollback-state-restored'
          | 'target-ready'
        version: string
        startedAt: string
      }
    | {
        operation: 'decommission'
        phase: 'prepared' | 'stop-dispatched' | 'process-exited'
        version: string
        startedAt: string
      }
    | null
  /** Terminals the daemon runs; `null` counts are unverifiable and block updates and stops. */
  terminals: OrcadTerminalCensus
  /** An unfinished dormant migration into this server; a rollback is refused while it runs. */
  migration: {
    migrationId: string
    phase: OrcadMigrationSourceCutoverPhase
    startedAt: string
  } | null
  /** The last update this client deferred for this server, cleared once one goes through. */
  deferredUpdate: (OrcadManagedDeferral & { deferredAt: string }) | null
  /** The Orca release that activated `activeVersion`; absent when unknown or from older desktops. */
  activeAppVersion?: string | null
  /** This desktop's bundled build when Update would move the host to it; absent from older desktops. */
  availableUpdate?: string | null
}

/** True when this desktop can update the host now: no recovery or migration, and a build to move to. */
export function orcadManagedStatusOffersUpdate(status: OrcadManagedRuntimeStatus): boolean {
  return (
    status.recovery === null &&
    status.migration === null &&
    Boolean(status.availableUpdate || status.deferredUpdate)
  )
}

export type OrcadManagedConversionResult =
  | {
      /** Committed on the server and retired from the SSH host. */
      outcome: 'converted'
      environment: PublicKnownRuntimeEnvironment
      migrationId: string
      /** Projects the server already held, so this desktop's own state for them did not move. */
      linkedProjects?: SshManagedServerLinkedProject[]
      /** Moved automations the server would not re-enable; they stay off there. */
      automationsLeftDisabled?: number
    }
  | OrcadManagedDeferral
  | OrcadManagedRefusal

export type OrcadManagedPendingMigrationRow = {
  migrationId: string
  environmentId: string
  name: string
  sshTargetId: string
  phase: OrcadMigrationSourceCutoverPhase
  startedAt: string
}

export type OrcadDeltaMoveRow = {
  kind: 'repository' | 'folder-workspace' | 'project-group'
  id: string
  label: string
}

/** What moving a host's newer projects would add, and what the server will keep as it is. */
export type OrcadDeltaMovePreview = {
  sshTargetId: string
  environmentId: string
  added: OrcadDeltaMoveRow[]
  /** Projects an older build changed or removed; the server keeps its own copy of these. */
  notReflected: { edited: OrcadDeltaMoveRow[]; removed: OrcadDeltaMoveRow[] }
  blockers: OrcadMigrationBlocker[]
}

export type OrcadDeltaMoveResult =
  | { outcome: 'moved'; migrationId: string }
  | { outcome: 'refused'; code: string; reason: string; blockers?: OrcadMigrationBlocker[] }
