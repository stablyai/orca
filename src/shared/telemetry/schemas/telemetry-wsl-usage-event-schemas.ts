import { z } from 'zod'
import {
  WSL_BRIDGE_HOLD_REASON_VALUES,
  WSL_BRIDGE_STAYS_ON_REASON_VALUES
} from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  wslMovePathConflictWithSchema,
  wslMoveUnverifiableReasonsSchema
} from './telemetry-wsl-move-event-schemas'

// Counts only ever leave as these buckets, so a payload can't single out an install by an exact tally.
export const WSL_USAGE_COUNT_BUCKETS = ['0', '1', '2-5', '6-20', '21+'] as const
export type WslUsageCountBucket = (typeof WSL_USAGE_COUNT_BUCKETS)[number]

export function bucketWslUsageCount(count: number): WslUsageCountBucket {
  if (count <= 0) {
    return '0'
  }
  if (count === 1) {
    return '1'
  }
  if (count <= 5) {
    return '2-5'
  }
  return count <= 20 ? '6-20' : '21+'
}

const countBucketSchema = lazyZodSchema(() => z.enum(WSL_USAGE_COUNT_BUCKETS))

// Daily, Windows-only aggregate of WSL adoption. No paths, distro names, or repo names by design.
export const wslUsageSnapshotSchema = lazyZodSchema(() =>
  z
    .object({
      wsl_installed: z.boolean(),
      /** WSL package major.minor from its MSI registration; omitted for inbox/Store WSL or unreadable. */
      wsl_version: z
        .string()
        .regex(/^\d{1,3}\.\d{1,3}$/)
        .optional(),
      /** False when the distro registry could not be read, so the distro buckets mean "unknown", not 0. */
      distro_registry_readable: z.boolean(),
      distros_installed: countBucketSchema,
      /** Omitted when running state wasn't probed (no WSL project). Optional, so older payloads validate. */
      distros_running: countBucketSchema.optional(),
      distros_wsl1: countBucketSchema,
      distros_wsl2: countBucketSchema,
      projects_wsl_total: countBucketSchema,
      projects_wsl_distro_fs: countBucketSchema,
      projects_wsl_windows_drive: countBucketSchema,
      /**
       * Windows-drive WSL repos with a linked worktree WSL Git made: Git for Windows can't take
       * them over. Optional, so older builds' payloads still validate.
       */
      projects_wsl_windows_drive_wsl_worktrees: countBucketSchema.optional(),
      projects_wsl_git: countBucketSchema,
      projects_wsl_folder: countBucketSchema,
      project_distros_used: countBucketSchema,
      wsl_hosts_gate_open: z.boolean(),
      /** open / serve-only / closed. Optional, so older builds' payloads still validate. */
      wsl_hosts_gate_state: z.enum(['open', 'serve-only', 'closed']).optional(),
      /** The user's WSL hosts setting: with it off, the bridge never goes offline. */
      wsl_hosts_setting_on: z.boolean().optional(),
      /** The cached remote WSL hosts policy applied at launch. Optional, for older builds. */
      wsl_hosts_policy: z.enum(['allow', 'block', 'missing']).optional(),
      /** With a block only: whether it asks for moved projects back. Optional, for older builds. */
      wsl_hosts_moved_projects: z.enum(['keep', 'bring-back']).optional(),
      /** Stage 2 auto-move for this run; a percent rollout says whether it reaches this install. */
      wsl_move_auto_move: z.enum(['off', 'on', 'rollout_in', 'rollout_out']).optional(),
      /**
       * The bridge offline for this run; a percent rollout says whether it reaches this install.
       * `phone_hold`: it does, but a phone holds automatic moves, so the bridge stays online.
       * `setup_hold`: likewise, as the WSL host of a distro with bridge projects can't be set up or take them.
       */
      wsl_bridge_offline: z
        .enum(['off', 'on', 'rollout_in', 'rollout_out', 'phone_hold', 'setup_hold'])
        .optional(),
      /** Why the bridge stays on whatever happens to its projects; omitted when only a hold can. */
      wsl_bridge_stays_on_reason: z.enum(WSL_BRIDGE_STAYS_ON_REASON_VALUES).optional(),
      /**
       * What holds the bridge online, or would once a rollout reaches this install: each reason once.
       * Held now only with `setup_hold`; never offline anyway while `wsl_hosts_setting_on` is false.
       */
      wsl_bridge_hold_reasons: z
        .array(z.enum(WSL_BRIDGE_HOLD_REASON_VALUES))
        .min(1)
        .max(WSL_BRIDGE_HOLD_REASON_VALUES.length)
        .optional(),
      /** The same two as in `wsl_move`, for `blocked_unverifiable` and `left_host_path_conflict`. */
      wsl_bridge_hold_unverifiable_reasons: wslMoveUnverifiableReasonsSchema.optional(),
      wsl_bridge_hold_path_conflict_with: wslMovePathConflictWithSchema.optional(),
      /**
       * Whether `orca serve` ever ran on this profile, from builds that mark it. That server hosts no
       * WSL distro and sends no event, so one whose app is never opened is missing here.
       */
      profile_served_by_orca_serve: z.boolean().optional(),
      /**
       * Whether `gh` or `glab` answered from the default distro in the last 7 days because Windows
       * has none. Only calls without a project folder fall back there.
       */
      gh_from_default_distro: z.boolean().optional(),
      glab_from_default_distro: z.boolean().optional(),
      /** Whether the floating workspace starts in a folder reached through a distro; omitted on an unknown drive. */
      floating_folder_in_distro: z.boolean().optional(),
      /**
       * Movable bridge projects (`\\wsl.localhost` paths run from Windows, not on `/mnt/<x>`, and
       * from builds that send `bridge_projects_unknown_drive`, drives mapped to one).
       * `bridge_projects` and the version and move-state buckets count unmoved ones only;
       * `bridge_projects_moved` counts those a move took (by the move journal). Move state `none`
       * is the set the move prompt is offered for. The move states are omitted while the move
       * orchestrator isn't running. All optional, so older builds' payloads still validate.
       */
      bridge_projects: countBucketSchema.optional(),
      bridge_projects_moved: countBucketSchema.optional(),
      /**
       * Unmoved projects on a drive whose target isn't known, so `bridge_projects` can't count them.
       * From builds that send `bridge_projects_missing_drive`, also those with only a worktree, or
       * the place for new ones, on such a drive.
       */
      bridge_projects_unknown_drive: countBucketSchema.optional(),
      /**
       * Also on the bridge, but no move takes them and `bridge_projects` leaves them out: Windows
       * drives opened through a distro (`\\wsl.localhost\<d>\mnt\c`), and repos outside every
       * distro with worktrees, or the place for new ones, reached through one.
       */
      bridge_projects_windows_drive: countBucketSchema.optional(),
      bridge_projects_distro_worktrees: countBucketSchema.optional(),
      /**
       * Two parts of `bridge_projects_distro_worktrees`: only the place for new worktrees is in a
       * distro; and a worktree is, in a project that runs in WSL, which Orca offers to move to the
       * Windows drive. The rest have a worktree there and no such offer.
       */
      bridge_projects_distro_location_only: countBucketSchema.optional(),
      bridge_projects_distro_worktrees_drive_move: countBucketSchema.optional(),
      /** As the unknown drives, for a letter that had no drive when Orca last looked. */
      bridge_projects_missing_drive: countBucketSchema.optional(),
      bridge_projects_wsl1: countBucketSchema.optional(),
      bridge_projects_wsl2: countBucketSchema.optional(),
      bridge_projects_move_none: countBucketSchema.optional(),
      bridge_projects_move_in_progress: countBucketSchema.optional(),
      bridge_projects_move_parked: countBucketSchema.optional(),
      bridge_projects_move_declined: countBucketSchema.optional(),
      bridge_projects_move_failed: countBucketSchema.optional(),
      /**
       * What finished moves left here, for retiring the mover. Retained local rows (kept for
       * downgrade until the purge) and, from a dry run of the purge planner, why each stays:
       * inside the grace, a folder or mapped-drive move (held until the downgrade floor), no
       * recorded distro GUID, no fresh answer from the move's host, `other` (unrecorded, unsettled
       * distro, or no longer held), or `eligible`; omitted while the record is unprovable.
       * `eligible` is an upper bound: the dry run skips the registry and sidecar checks, so it is no
       * purge forecast. Moves the journal holds before commit (startup resets them) and committed
       * ones not yet `retained`, both omitted while the journal is unreadable. The moved-chat record's health,
       * and this run's last purge pass (omitted before one ran). All optional, so older builds'
       * payloads still validate.
       */
      moved_rows_retained: countBucketSchema.optional(),
      moved_rows_retained_grace: countBucketSchema.optional(),
      moved_rows_retained_folder: countBucketSchema.optional(),
      moved_rows_retained_mapped_drive: countBucketSchema.optional(),
      moved_rows_retained_no_guid: countBucketSchema.optional(),
      moved_rows_retained_no_fresh_answer: countBucketSchema.optional(),
      moved_rows_retained_other: countBucketSchema.optional(),
      moved_rows_retained_eligible: countBucketSchema.optional(),
      move_journal_readable: z.boolean().optional(),
      move_journals_precommit: countBucketSchema.optional(),
      move_journals_committed_unretained: countBucketSchema.optional(),
      /**
       * Workspaces on a Windows drive whose saved tabs a finished move sent to the host under their
       * Windows path, so neither side shows them. From the move records alone: tabs reopened or
       * folders deleted since still count. Omitted while the journal is unreadable.
       */
      moved_drive_workspaces_with_tabs: countBucketSchema.optional(),
      moved_chat_record: z.enum(['ok', 'missing', 'damaged', 'version', 'entry', 'io']).optional(),
      moved_row_purge: z
        .enum([
          'off',
          'unprovable',
          'nothing_retained',
          'state_unreadable',
          'registry_unreadable',
          'none',
          'purged',
          'failed'
        ])
        .optional(),
      /**
       * Distros by how their last legacy Codex auth drain this run ended; tells when the drain can
       * go. `nothing`: no legacy auth to move, already drained, or waiting on a legacy pane.
       * `drained`: the apply ran and exited 0 (or recovery found its marker), not proof auth moved.
       * `deferred`: inspect unavailable or unreadable, or no destination yet. `failed`: a step
       * failed. Omitted before any drain ran this launch. Optional, for older builds.
       */
      codex_auth_drain_nothing: countBucketSchema.optional(),
      codex_auth_drain_drained: countBucketSchema.optional(),
      codex_auth_drain_deferred: countBucketSchema.optional(),
      codex_auth_drain_failed: countBucketSchema.optional(),
      /**
       * Installed user distros not proven free of a retired Codex sign-in, over all launches. Proven:
       * Orca looked inside and found neither a sign-in nor an unfinished drain. Never looked, a
       * failed look and a later find all count here. Omitted while the registry is unreadable.
       * `_left`: of those, where Orca looked and a sign-in, an unfinished drain or a Codex terminal
       * on the retired home was there. Omitted also while the saved looks are unreadable.
       */
      codex_auth_drain_unproven: countBucketSchema.optional(),
      codex_auth_drain_unproven_left: countBucketSchema.optional()
    })
    .strict()
)

/** How the account delivery a ready WSL host starts ended; later selection changes send nothing. */
export const wslAccountDeliverySchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(['delivered', 'distro_stopped', 'unverifiable', 'host_too_old', 'error']),
      since_ready_bucket: z.enum(['lt_1s', '1s_5s', 'gt_5s'])
    })
    .strict()
)

export type WslAccountDeliveryOutcome = z.infer<typeof wslAccountDeliverySchema>['outcome']
export type WslUsageSnapshotProps = z.infer<typeof wslUsageSnapshotSchema>
