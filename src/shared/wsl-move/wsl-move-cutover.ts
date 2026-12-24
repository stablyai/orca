/** Keep local WSL move journals outside the profile store so SSH-only builds never read them (mover design §4.4). */
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { parseOrcadMigrationManifest } from '../orcad-migration/orcad-migration-manifest-validation'
import type {
  OrcadMigrationLocalWslManifestSource,
  OrcadMigrationManifest
} from '../orcad-migration/orcad-migration-manifest'
import { isOrcadMigrationLocalWslSource } from '../orcad-migration/orcad-migration-source-kind'
import { WslMoveBrowserCookieCopySchema } from './wsl-move-browser-cookie-copy'
import {
  WslMappedDrivesSchema,
  WslMoveDriveFoldersSchema,
  type WslMappedDrive
} from './wsl-mapped-drive-paths'
import { isWorkspaceKey } from '../workspace/identity/workspace-scope'
import { parseExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import {
  MAX_ORCAD_MIGRATION_TERMINAL_RESTORE_HINTS,
  isOrcadMigrationTerminalRestoreHintCwd,
  isOrcadMigrationTerminalRestoreHintPaneKey
} from '../orcad-migration/orcad-migration-terminal-restore-hints'

const isExecutionHostId = (value: string): value is ExecutionHostId =>
  parseExecutionHostId(value) !== null

export const WSL_MOVE_CUTOVER_VERSION = 1
/**
 * A move that took mapped-drive projects. Builds before it accept only version 1, so they read
 * such a record as unreadable and fence every WSL project rather than recover it without the
 * mapping (their parser would drop `mappedDrives` and treat `W:\` rows as outside the move).
 */
export const WSL_MOVE_MAPPED_DRIVE_CUTOVER_VERSION = 2

/** In order; each crash point resumes from the last one written (design, section 4.4). */
export const WSL_MOVE_CUTOVER_PHASES = [
  'prepared',
  'source-fenced',
  'quiesced',
  'destination-staged',
  'blobs-transferred',
  'destination-committed',
  'client-rewritten',
  'retained'
] as const

export type WslMoveCutoverPhase = (typeof WSL_MOVE_CUTOVER_PHASES)[number]

/** Who started a move: the orchestrator on its own, or the user. */
export type WslMoveInitiator = 'auto' | 'user'

// Accept newer optional fields without making journals unreadable.
const WslMoveCutoverSchema = lazyZodSchema(() =>
  z.object({
    version: z.union([
      z.literal(WSL_MOVE_CUTOVER_VERSION),
      z.literal(WSL_MOVE_MAPPED_DRIVE_CUTOVER_VERSION)
    ]),
    migrationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    phase: z.enum(WSL_MOVE_CUTOVER_PHASES),
    startedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    destinationEnvironmentId: z.string().min(1).max(256),
    destinationName: z.string().min(1).max(1_024),
    journalKey: z.string().min(1).max(1_024),
    manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    // Local daemon sessions the quiesce proved exited; any other live session in scope is new work.
    provenExitedSessionIds: z.array(z.string().min(1).max(1_024)).max(10_000),
    // Desktop stores already rewritten after commit, so a crash redoes only the rest.
    rewrittenStores: z.array(z.string().min(1).max(128)).max(256),
    // Workspaces the host partition was seeded with, so a re-run never revives a closed tab.
    seededHostWorkspaceIds: z.array(z.string().min(1).max(4_096)).max(10_000).optional(),
    // What the move did with the desktop's browser logins. Lenient: a newer build's reason must not
    // make the whole journal unreadable here.
    browserCookieCopy: WslMoveBrowserCookieCopySchema.optional().catch(undefined),
    supersedesMigrationId: z.string().min(1).max(128).optional(),
    // Each paused pane's last folder, captured at `quiesced`; the restore-hints blob is built from it.
    // Lenient: a malformed list reads as absent, so it never makes the journal unreadable.
    terminalRestoreHints: z
      .array(
        z.object({
          paneKey: z.string().refine(isOrcadMigrationTerminalRestoreHintPaneKey),
          cwd: z.string().refine(isOrcadMigrationTerminalRestoreHintCwd)
        })
      )
      .max(MAX_ORCAD_MIGRATION_TERMINAL_RESTORE_HINTS)
      .optional()
      .catch(undefined),
    // Automations the manifest carries disabled (the wire only takes disabled ones) that were on
    // here; the host turns them back on after commit. Set with the record, never changed after.
    automationsToReenable: z.array(z.string().min(1).max(1_024)).max(10_000).optional(),
    // Subset of `automationsToReenable` already confirmed on the host, so a timed-out or failed
    // turn resumes with only the rest. Lenient: a malformed list reads as absent and retries all.
    reenabledAutomationIds: z
      .array(z.string().min(1).max(1_024))
      .max(10_000)
      .optional()
      .catch(undefined),
    // A refused undo turned these off on the host and could not turn them back on yet; retried.
    // Lenient: a malformed list reads as absent.
    hostAutomationsLeftOff: z
      .array(z.string().min(1).max(1_024))
      .max(10_000)
      .optional()
      .catch(undefined),
    // Each moved automation's host state as an undo first read it, before turning any off: the
    // user's choice, which the copy here takes on release. Kept so a crash or a refusal that left
    // one off never reads that off as the choice. Lenient, like the list above.
    undoHostAutomationIntent: z
      .record(z.string().min(1).max(1_024), z.boolean())
      .optional()
      .catch(undefined),
    // Startup's catch-up ran for this pre-local-automations move, so it never re-disables a copy re-enabled here.
    localAutomationsCaughtUp: z.literal(true).optional().catch(undefined),
    // Drive letters mapped into the distro when the move was planned; every recovery reads these,
    // never the drive. Strict: a malformed list fails closed.
    mappedDrives: WslMappedDrivesSchema.optional(),
    // Moved workspaces on a Windows drive, by folder. Kept out of mappedDrives, whose readers take
    // the whole letter for the distro's. Set with the record, never changed after. Lenient, as an
    // older build drops it: without it those workspaces' unsaved edits stay in the saved copy here.
    driveFolders: WslMoveDriveFoldersSchema.optional().catch(undefined),
    // Workspace folders the host doesn't list, whose rows stay here. Set with the record, never
    // changed after. Lenient: without it their ids map onto the host too, where nothing lists them.
    unmovedWorktreePaths: z
      .array(z.string().min(1).max(4_096))
      .max(10_000)
      .optional()
      .catch(undefined),
    // The window's focus just before the move's pause cleared it (the pause sleeps the active
    // workspace and saves that), so the rewrite can still move it onto the host. Set with the
    // record, never changed after. Lenient: a malformed value reads as absent.
    focusBeforePause: z
      .object({
        activeWorktreeId: z.string().min(1).max(4_096).nullable(),
        activeWorkspaceKey: z.string().max(4_096).refine(isWorkspaceKey).nullable(),
        activeWorkspaceExecutionHostId: z.string().max(1_024).refine(isExecutionHostId).nullable()
      })
      .optional()
      .catch(undefined),
    // Kept for telemetry on a later undo or host failure. Lenient: an unknown value reads as absent.
    initiator: z.enum(['auto', 'user']).optional().catch(undefined),
    // Projects a Move to a replaced distro's host gave back to re-take; the signed manifest keeps
    // them. Only grows. Lenient: a malformed value reads as absent, so its projects stay moved.
    released: z
      .object({
        repoIds: z.array(z.string().min(1).max(1_024)).max(10_000),
        folderWorkspaceIds: z.array(z.string().min(1).max(1_024)).max(10_000)
      })
      .optional()
      .catch(undefined),
    manifest: z.unknown()
  })
)

export type WslMoveCutover = Omit<z.infer<typeof WslMoveCutoverSchema>, 'manifest'> & {
  manifest: OrcadMigrationManifest & { source: OrcadMigrationLocalWslManifestSource }
}

/** The local session's focus a move journals before its pause clears it. */
export type WslMoveFocusBeforePause = NonNullable<WslMoveCutover['focusBeforePause']>

/** One in-flight move per distro; WSL resolves distro names case-insensitively. */
export function wslMoveJournalKey(distro: string): string {
  return `local-wsl:${distro.toLowerCase()}`
}

/** Every drive path the move's rewrites map. Whether a project moved is mappedDrives' alone. */
export function wslMoveRewriteDrives(
  move: Pick<WslMoveCutover, 'mappedDrives' | 'driveFolders'>
): WslMappedDrive[] {
  return [...(move.mappedDrives ?? []), ...(move.driveFolders ?? [])]
}

/** The record version a move with these mapped drives is written as. */
export function wslMoveCutoverVersionFor(
  mappedDrives: readonly unknown[] | undefined
): WslMoveCutover['version'] {
  return mappedDrives?.length ? WSL_MOVE_MAPPED_DRIVE_CUTOVER_VERSION : WSL_MOVE_CUTOVER_VERSION
}

/** Throws on anything that is not exactly a WSL move whose manifest matches its binding. */
export function parseWslMoveCutover(value: unknown): WslMoveCutover {
  const record = WslMoveCutoverSchema.parse(value)
  // Version 2 exactly when drives were mapped, so no older build can read a mapped move.
  if (record.version !== wslMoveCutoverVersionFor(record.mappedDrives)) {
    throw new Error('wsl_move_cutover_version_mismatch')
  }
  const manifest = parseOrcadMigrationManifest(record.manifest)
  const { source } = manifest
  if (
    !isOrcadMigrationLocalWslSource(source) ||
    manifest.migrationId !== record.migrationId ||
    manifest.manifestSha256 !== record.manifestSha256 ||
    manifest.destinationEnvironmentId !== record.destinationEnvironmentId ||
    wslMoveJournalKey(source.distro) !== record.journalKey
  ) {
    throw new Error('wsl_move_cutover_binding_mismatch')
  }
  return { ...record, manifest: { ...manifest, source } }
}

/**
 * The projects a move still holds: its manifest's scope less any it released to a new host. Only a
 * finished move releases, so `released` on any other phase never un-fences a project in flight.
 */
export function wslMoveCutoverScope(
  cutover: Pick<WslMoveCutover, 'manifest' | 'released' | 'phase'>
): {
  repoIds: string[]
  folderWorkspaceIds: string[]
} {
  const { scopeRepoIds, scopeFolderWorkspaceIds } = cutover.manifest.source
  const released = isWslMoveCutoverFinished(cutover) ? cutover.released : undefined
  const repos = new Set(released?.repoIds)
  const folders = new Set(released?.folderWorkspaceIds)
  return {
    repoIds: scopeRepoIds.filter((id) => !repos.has(id)),
    folderWorkspaceIds: scopeFolderWorkspaceIds.filter((id) => !folders.has(id))
  }
}

export function isWslMoveCutoverFinished(cutover: Pick<WslMoveCutover, 'phase'>): boolean {
  return cutover.phase === 'retained'
}
