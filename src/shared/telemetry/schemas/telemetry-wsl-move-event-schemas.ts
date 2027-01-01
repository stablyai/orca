import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  WSL_HOST_FAILED_STEP_VALUES,
  WSL_HOST_HANG_TIMER_VALUES,
  WSL_HOST_HANG_WHERE_VALUES,
  WSL_HOST_WSL_ERROR_VALUES,
  WSL_HOST_FAILURE_REASON_VALUES,
  WSL_SHARED_SERVER_KIND_VALUES
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import {
  WSL_MOVE_MISSING_WORKSPACE_REASON_VALUES,
  WSL_MOVE_PAUSE_REASON_VALUES
} from '../../wsl-move/wsl-move-pause-reason'
import {
  WSL_MOVE_CONNECT_WAIT_VALUES,
  WSL_MOVE_DROP_STEP_VALUES,
  WSL_MOVE_HOST_DROP_VALUES
} from '../../wsl-move/wsl-move-host-drop'
import { WSL_MOVE_LIVE_TERMINAL_VALUES } from '../../wsl-move/wsl-move-live-terminal'
import { WSL_MOVE_TERMINAL_STOP_CAUSE_VALUES } from '../../wsl-move/wsl-move-terminal-stop-cause'
import { WSL_MOVE_RESET_DETAIL_VALUES } from '../../wsl-move/wsl-move-reset-detail'
import { WSL_MOVE_WINDOW_CASE_VALUES } from '../../wsl-move/wsl-move-window-case'
import { WSL_MOVE_EXPORT_REASON_VALUES } from '../../wsl-move/wsl-move-export-reason'
import {
  WSL_MOVE_CHANGED_PART_VALUES,
  WSL_MOVE_MANIFEST_PART_VALUES
} from '../../wsl-move/wsl-move-driver-types'
import {
  WSL_MOVE_PATH_CONFLICT_WITH_VALUES,
  WSL_MOVE_UNVERIFIABLE_REASON_VALUES
} from '../../wsl-move/wsl-move-unverifiable-reason'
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
  'distro_replaced',
  'distro_unverified',
  'other'
] as const

/** The last move phase the desktop journaled before it was reset or left waiting. */
const WSL_MOVE_PHASE_VALUES = [
  'none',
  'before_stage',
  'destination_staged',
  'blobs_transferred',
  'destination_committed'
] as const

/** Why a move left projects here, or had none to take, when the reason is one worth counting. */
export const WSL_MOVE_LEFT_OUT_REASON_VALUES = [
  'outside_workspace_tabs',
  'saved_state_blocked',
  'shared_automation_blocked',
  'saved_state_clash',
  // Too much for one move with the others: the next move takes it.
  'next_move'
] as const

/** Each reason once, however many projects have it: one row says all of them. */
const leftOutReasonsSchema = lazyZodSchema(() =>
  z
    .array(z.enum(WSL_MOVE_LEFT_OUT_REASON_VALUES))
    .min(1)
    .max(WSL_MOVE_LEFT_OUT_REASON_VALUES.length)
)

/** Each value once, as above. Why a terminal or chat couldn't be checked, by `terminals_blocked`. */
export const wslMoveUnverifiableReasonsSchema = lazyZodSchema(() =>
  z
    .array(z.enum(WSL_MOVE_UNVERIFIABLE_REASON_VALUES))
    .min(1)
    .max(WSL_MOVE_UNVERIFIABLE_REASON_VALUES.length)
)

/** Whose project already has the folder on the host, where a project stayed for that. */
export const wslMovePathConflictWithSchema = lazyZodSchema(() =>
  z
    .array(z.enum(WSL_MOVE_PATH_CONFLICT_WITH_VALUES))
    .min(1)
    .max(WSL_MOVE_PATH_CONFLICT_WITH_VALUES.length)
)

/** Why a move was put back to zero, or is waiting for its host. */
const WSL_MOVE_RESET_REASON_VALUES = [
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
  // Failures of the move or its preview that older builds sent as `other`.
  'window_unavailable',
  'host_call_dropped',
  'local_read_failed',
  'source_changed',
  'path_collision',
  'key_collision',
  // Saved data that failed validation, by what has to be repaired; `saved_state_invalid` is the rest.
  'saved_automation_invalid',
  'saved_automation_runs_invalid',
  'saved_session_invalid',
  'saved_lineage_invalid',
  'saved_workspace_invalid',
  'saved_history_invalid',
  'saved_window_state_invalid',
  'saved_project_invalid',
  // More rows or bytes than a move carries, whatever the data.
  'saved_limit_exceeded',
  'saved_state_invalid',
  // An earlier move of the distro is unfinished, often still finishing.
  'move_in_flight',
  'journal_failed',
  'host_rejected',
  'pause_failed',
  'other'
] as const

const WSL_MOVE_BYTES_BUCKETS = ['0', 'lt_1mb', '1mb_10mb', '10mb_100mb', 'gte_100mb'] as const

/** Chats a move paused though nothing proved their agent gone; absent for none. */
const WSL_MOVE_UNPROVEN_CHATS_BUCKETS = ['1', '2_5', 'gte_6'] as const

/** The most Sleep tries one pause of the move needed; absent when nothing was paused. */
const WSL_MOVE_SLEEP_TRIES_BUCKETS = ['1', '2', '3', 'gte_4'] as const

/** Terminals of the moved workspaces that ended only after their Sleep was given up, up to the
 *  move's own end; absent for none. */
const WSL_MOVE_LATE_SLEEP_ENDS_BUCKETS = ['1', '2_5', 'gte_6'] as const

/** Who started the move: the orchestrator on its own, or the user (dialog, prompt or Retry). */
const WSL_MOVE_INITIATOR_VALUES = ['auto', 'user'] as const
/** A recorded move's initiator; `unknown` for no move, or one journaled before it was recorded. */
const WSL_MOVE_RECORDED_INITIATOR_VALUES = [...WSL_MOVE_INITIATOR_VALUES, 'unknown'] as const

/** Time since a move started; never the timestamp itself. */
export const WSL_MOVE_AGE_BUCKETS = ['lt_1h', '1h_24h', '1d_7d', '7d_30d', 'gte_30d'] as const

// `started` counts attempts (it precedes refusals too) and carries placeholder buckets.
// `preview_failed` is a preview that threw, before any `started`; a refused preview sends nothing.
export const wslMoveSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum([
        'started',
        'finished',
        'reset',
        'refused',
        'waiting_for_host',
        'preview_failed'
      ]),
      refusal: z.enum(WSL_MOVE_REFUSAL_VALUES),
      phase: z.enum(WSL_MOVE_PHASE_VALUES),
      reset_reason: z.enum(WSL_MOVE_RESET_REASON_VALUES),
      duration_bucket: z.enum(SSH_RUNTIME_DURATION_BUCKETS),
      // Scrollback, shell history and restore hints sent: what the move had to carry.
      bytes_bucket: z.enum(WSL_MOVE_BYTES_BUCKETS),
      // Optional, so older builds' payloads still validate.
      initiator: z.enum(WSL_MOVE_INITIATOR_VALUES).optional(),
      // Only with a `pause_failed` refusal.
      pause_reason: z.enum(WSL_MOVE_PAUSE_REASON_VALUES).optional(),
      missing_workspace_reason: z.enum(WSL_MOVE_MISSING_WORKSPACE_REASON_VALUES).optional(),
      // Only with the `terminals_live` pause reason.
      live_terminal: z.enum(WSL_MOVE_LIVE_TERMINAL_VALUES).optional(),
      // Only with the `terminal_stop` pause reason; absent there means unknown.
      terminal_stop_cause: z.enum(WSL_MOVE_TERMINAL_STOP_CAUSE_VALUES).optional(),
      // Only with a `host_unavailable` refusal, or the `host_failed` transition.
      host_failure: z.enum(WSL_HOST_FAILURE_REASON_VALUES).optional(),
      // Only with the `other` reset reason of a move that was put back or waits for its host.
      reset_detail: z.enum(WSL_MOVE_RESET_DETAIL_VALUES).optional(),
      // Both only with the `host_call_dropped` reset reason.
      host_drop: z.enum(WSL_MOVE_HOST_DROP_VALUES).optional(),
      drop_step: z.enum(WSL_MOVE_DROP_STEP_VALUES).optional(),
      // Only with the `connect_timeout` host drop.
      connect_wait: z.enum(WSL_MOVE_CONNECT_WAIT_VALUES).optional(),
      // Only with a `preview_failed` whose reset reason is `window_unavailable`.
      window_case: z.enum(WSL_MOVE_WINDOW_CASE_VALUES).optional(),
      unproven_chats_bucket: z.enum(WSL_MOVE_UNPROVEN_CHATS_BUCKETS).optional(),
      sleep_tries_bucket: z.enum(WSL_MOVE_SLEEP_TRIES_BUCKETS).optional(),
      late_sleep_ends_bucket: z.enum(WSL_MOVE_LATE_SLEEP_ENDS_BUCKETS).optional(),
      // Only with a `manifest_too_large` refusal.
      manifest_largest_part: z.enum(WSL_MOVE_MANIFEST_PART_VALUES).optional(),
      // Only with a `scope_changed` refusal after the pause.
      changed_part: z.enum(WSL_MOVE_CHANGED_PART_VALUES).optional(),
      // Only with an `export_incomplete` refusal: which saved state, never its text.
      export_reason: z.enum(WSL_MOVE_EXPORT_REASON_VALUES).optional(),
      unverifiable_reasons: wslMoveUnverifiableReasonsSchema.optional(),
      path_conflict_with: wslMovePathConflictWithSchema.optional(),
      left_out_reasons: leftOutReasonsSchema.optional()
    })
    .strict()
)

/** What woke the move orchestrator for a distro; `timer` is a retry or deferred re-check. */
const WSL_MOVE_ORCHESTRATOR_TRIGGER_VALUES = [
  'connect',
  'project_opened',
  'launch_check',
  'startup',
  'user',
  'timer'
] as const

/** The state the orchestrator left the distro in; reported only when it changes. */
const WSL_MOVE_ORCHESTRATOR_TRANSITION_VALUES = [
  'idle',
  'pending',
  'deferred',
  'started',
  'waiting_for_host',
  'backoff',
  'parked',
  'done',
  'distro_gone',
  'distro_replaced',
  // Not state changes: Orca's own move waiting for the user (once a day), and its notice.
  'away_wait',
  'notice_shown',
  'notice_seen',
  // Its re-check could not tell whether the distro runs (once a day while that lasts).
  'host_unverified',
  // Its own move waits as the distro is stopped, or as the user keeps its host disconnected (each
  // once a day).
  'distro_stopped',
  'host_kept_disconnected',
  // Its own step could not set up or connect the host, so no move was tried (once a day).
  'host_failed',
  // A backoff that has failed for a day or more: at most once per distro per run while it lasts.
  'backoff_over_24h',
  // A new build's one retry of a parked distro ended in a park again.
  'still_parked'
] as const

/**
 * Why Orca's own move waited: input with the window shown, no idle time, a fresh wake, or a phone
 * connected through another computer (or a phone list that couldn't be read).
 */
const WSL_MOVE_ORCHESTRATOR_PRESENCE_VALUES = [
  'active',
  'idle_unreadable',
  'resumed',
  'relayed_phone',
  'relayed_phone_unreadable'
] as const

const WSL_MOVE_ORCHESTRATOR_PARK_REASON_VALUES = [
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

const WSL_MOVE_ORCHESTRATOR_ATTEMPT_BUCKETS = ['0', '1', '2_3', 'gte_4'] as const

// Same enum-only rule as `wsl_move`: no distro, project or migration id leaves.
export const wslMoveOrchestratorSchema = lazyZodSchema(() =>
  z
    .object({
      trigger: z.enum(WSL_MOVE_ORCHESTRATOR_TRIGGER_VALUES),
      transition: z.enum(WSL_MOVE_ORCHESTRATOR_TRANSITION_VALUES),
      refusal: z.enum(WSL_MOVE_REFUSAL_VALUES),
      reset_reason: z.enum(WSL_MOVE_RESET_REASON_VALUES),
      pause_reason: z.enum(WSL_MOVE_PAUSE_REASON_VALUES).optional(),
      missing_workspace_reason: z.enum(WSL_MOVE_MISSING_WORKSPACE_REASON_VALUES).optional(),
      // Only with a `host_unavailable` refusal, or the `host_failed` transition.
      host_failure: z.enum(WSL_HOST_FAILURE_REASON_VALUES).optional(),
      // All only with the `host_failed` transition; the hang ones only if a command got no answer.
      host_failed_step: z.enum(WSL_HOST_FAILED_STEP_VALUES).optional(),
      host_hang_where: z.enum(WSL_HOST_HANG_WHERE_VALUES).optional(),
      host_hang_timer: z.enum(WSL_HOST_HANG_TIMER_VALUES).optional(),
      // Only with the `distro_start` failure: WSL's own error code, never its text.
      host_wsl_error: z.enum(WSL_HOST_WSL_ERROR_VALUES).optional(),
      // Only with the `ssh_managed` failure.
      host_shared_server: z.enum(WSL_SHARED_SERVER_KIND_VALUES).optional(),
      host_failed_again: z.boolean().optional(),
      // Only with a `manifest_too_large` refusal.
      manifest_largest_part: z.enum(WSL_MOVE_MANIFEST_PART_VALUES).optional(),
      // Only with a `scope_changed` refusal after the pause.
      changed_part: z.enum(WSL_MOVE_CHANGED_PART_VALUES).optional(),
      // Only with an `export_incomplete` refusal: which saved state, never its text.
      export_reason: z.enum(WSL_MOVE_EXPORT_REASON_VALUES).optional(),
      unverifiable_reasons: wslMoveUnverifiableReasonsSchema.optional(),
      path_conflict_with: wslMovePathConflictWithSchema.optional(),
      left_out_reasons: leftOutReasonsSchema.optional(),
      park_reason: z.enum(WSL_MOVE_ORCHESTRATOR_PARK_REASON_VALUES),
      attempt_bucket: z.enum(WSL_MOVE_ORCHESTRATOR_ATTEMPT_BUCKETS),
      presence: z.enum(WSL_MOVE_ORCHESTRATOR_PRESENCE_VALUES).optional()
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
