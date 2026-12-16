import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SSH_RUNTIME_DURATION_BUCKETS } from './telemetry-ssh-runtime-event-schemas'

// Why enum-only: these rows size how WSL moves end. A distro, repo or path name, a migration
// id or a raw error would identify a machine, so none may appear; unknown codes become `other`.

/** A refusal's code without its `wsl_move_` prefix. */
export const WSL_MOVE_REFUSAL_VALUES = [
  'none',
  'unavailable',
  'already_running',
  'undo_running',
  'already_in_flight',
  'nothing_new',
  'host_unavailable',
  'host_update_required',
  'terminals_blocked',
  'export_incomplete',
  'manifest_too_large',
  'pause_failed',
  'scope_changed',
  'cancelled',
  'finished_earlier_move',
  'other'
] as const

/** The last move phase the desktop journaled before it was reset or left waiting. */
export const WSL_MOVE_PHASE_VALUES = [
  'none',
  'before_stage',
  'destination_staged',
  'blobs_transferred',
  'destination_committed'
] as const

/** Why a move was put back to zero, or is waiting for its host. */
export const WSL_MOVE_RESET_REASON_VALUES = [
  'none',
  'staged_claim_conflict',
  'repository_path_conflict',
  'host_unreachable',
  'distro_unregistered',
  'stage_rejected',
  'blob_rejected',
  'commit_rejected',
  'terminals_started',
  'exit_unverifiable',
  'other'
] as const

export const WSL_MOVE_BYTES_BUCKETS = [
  '0',
  'lt_1mb',
  '1mb_10mb',
  '10mb_100mb',
  'gte_100mb'
] as const

/** Who started the move: the orchestrator on its own, or the user (dialog, prompt or Retry). */
export const WSL_MOVE_INITIATOR_VALUES = ['auto', 'user'] as const
/** A recorded move's initiator; `unknown` for no move, or one journaled before it was recorded. */
export const WSL_MOVE_RECORDED_INITIATOR_VALUES = [...WSL_MOVE_INITIATOR_VALUES, 'unknown'] as const

/** Time since a move started; never the timestamp itself. */
export const WSL_MOVE_AGE_BUCKETS = ['lt_1h', '1h_24h', '1d_7d', '7d_30d', 'gte_30d'] as const

// `started` counts attempts (it precedes refusals too) and carries placeholder buckets.
export const wslMoveSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(['started', 'finished', 'reset', 'refused', 'waiting_for_host']),
      refusal: z.enum(WSL_MOVE_REFUSAL_VALUES),
      phase: z.enum(WSL_MOVE_PHASE_VALUES),
      reset_reason: z.enum(WSL_MOVE_RESET_REASON_VALUES),
      duration_bucket: z.enum(SSH_RUNTIME_DURATION_BUCKETS),
      // Scrollback, shell history and restore hints sent: what the move had to carry.
      bytes_bucket: z.enum(WSL_MOVE_BYTES_BUCKETS),
      // Optional, so older builds' payloads still validate.
      initiator: z.enum(WSL_MOVE_INITIATOR_VALUES).optional()
    })
    .strict()
)

/** What woke the move orchestrator (D3a) for a distro; `timer` is a retry or deferred re-check. */
export const WSL_MOVE_ORCHESTRATOR_TRIGGER_VALUES = [
  'connect',
  'project_opened',
  'startup',
  'user',
  'timer'
] as const

/** The state the orchestrator left the distro in; reported only when it changes. */
export const WSL_MOVE_ORCHESTRATOR_TRANSITION_VALUES = [
  'idle',
  'pending',
  'deferred',
  'started',
  'waiting_for_host',
  'backoff',
  'parked',
  'done',
  'distro_gone',
  // Retired with the R38 Restore; kept so older builds' rows still validate.
  'restore_offered',
  'distro_replaced',
  // Not state changes: Orca's own move waiting for the user (once a day), and its notice.
  'away_wait',
  'notice_shown',
  'notice_seen',
  // Its re-check could not tell whether the distro runs (once a day while that lasts).
  'host_unverified'
] as const

/** Why Orca's own move waited: input with the window shown, no idle time, or a fresh wake. */
export const WSL_MOVE_ORCHESTRATOR_PRESENCE_VALUES = [
  'active',
  'idle_unreadable',
  'resumed'
] as const

export const WSL_MOVE_ORCHESTRATOR_PARK_REASON_VALUES = [
  'none',
  'export_incomplete',
  'manifest_too_large',
  'host_update_required',
  'attempts_exhausted',
  'not_now',
  'declined',
  'removal_pending',
  'stuck',
  'finish_pending',
  'path_conflict'
] as const

export const WSL_MOVE_ORCHESTRATOR_ATTEMPT_BUCKETS = ['0', '1', '2_3', 'gte_4'] as const

// Same enum-only rule as `wsl_move`: no distro, project or migration id leaves.
export const wslMoveOrchestratorSchema = lazyZodSchema(() =>
  z
    .object({
      trigger: z.enum(WSL_MOVE_ORCHESTRATOR_TRIGGER_VALUES),
      transition: z.enum(WSL_MOVE_ORCHESTRATOR_TRANSITION_VALUES),
      refusal: z.enum(WSL_MOVE_REFUSAL_VALUES),
      reset_reason: z.enum(WSL_MOVE_RESET_REASON_VALUES),
      park_reason: z.enum(WSL_MOVE_ORCHESTRATOR_PARK_REASON_VALUES),
      attempt_bucket: z.enum(WSL_MOVE_ORCHESTRATOR_ATTEMPT_BUCKETS),
      presence: z.enum(WSL_MOVE_ORCHESTRATOR_PRESENCE_VALUES).optional()
    })
    .strict()
)

/** How "use this project here again" ended; refusals keep the result's own reason. */
export const WSL_MOVE_UNDO_OUTCOME_VALUES = [
  'released',
  'not_moved',
  'superseded',
  'move_running',
  'host_still_running',
  'host_unreachable',
  'unsaved_files',
  'failed',
  // The undo threw instead of returning a refusal.
  'threw',
  'other'
] as const

// Same enum-only rule as `wsl_move`: no distro, project or migration id leaves.
export const wslMoveUndoSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(WSL_MOVE_UNDO_OUTCOME_VALUES),
      duration_bucket: z.enum(SSH_RUNTIME_DURATION_BUCKETS),
      // The undone move's initiator and age. Optional, so older builds' payloads still validate.
      initiator: z.enum(WSL_MOVE_RECORDED_INITIATOR_VALUES).optional(),
      since_move_bucket: z.enum(['none', ...WSL_MOVE_AGE_BUCKETS]).optional(),
      // One project's "use here again", or R38 Restore bringing a replaced distro's moves back.
      undo_kind: z.enum(['use_here', 'restore']).optional()
    })
    .strict()
)

// A moved distro's host connecting or failing to within 7 days of the move: at most one row of
// each outcome per move per run, from host status changes Orca already publishes (no polling).
export const wslMoveHostHealthSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(['connected', 'failed']),
      since_move_bucket: z.enum(['lt_1h', '1h_24h', '1d_7d']),
      initiator: z.enum(WSL_MOVE_RECORDED_INITIATOR_VALUES)
    })
    .strict()
)
