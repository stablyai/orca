/** Why a distro's bridge projects keep the bridge online. Telemetry sends these as they are. */
import { WSL_HOST_FAILURE_REASON_VALUES } from './wsl-host-failure-reason'

/** Why Orca's own move of a distro doesn't get through, though its host may be up. */
export const WSL_MOVE_STOPPED_REASON_VALUES = [
  'manifest_too_large',
  'host_update_required',
  'export_incomplete',
  'attempts_exhausted',
  'path_conflict',
  'stuck',
  /** Never parks, but its waits reached their longest step. */
  'keeps_failing',
  /** As that, but only checks failed and no start of a move: a check that passes ends it. */
  'checks_keep_failing',
  /** Open work the user can't end with a click. */
  'blocked_agent_not_resumable',
  'blocked_unverifiable',
  'blocked_scrollback_too_large',
  /** Work still running: may never end by itself, and Orca never ends it. */
  'blocked_process_running',
  'blocked_agent_working',
  'blocked_agent_waiting',
  'blocked_automation_running',
  'blocked_dispatch_running',
  /** Orca's window didn't answer about its terminals, for hours. */
  'window_unavailable',
  /** The user's Move to a replaced distro's host failed. */
  'replaced_distro_failed',
  /** The saved moves can't be read, or a newer build wrote them: automatic steps wait. */
  'move_state_unreadable',
  'move_state_newer',
  /** Their file was damaged, so Orca parked the distro as if the user had declined. */
  'move_state_lost',
  /** A move the user started failed, and Orca may never try that distro itself. */
  'user_move_failed',
  /** A Windows-drive project that can't be opened at its drive path. */
  'drive_not_convertible'
] as const

/** Why a move leaves a project here that has no other way back. */
export const WSL_MOVE_LEFT_REASON_VALUES = [
  'left_mixed_locations',
  'left_windows_git_worktrees',
  'left_windows_git_dir',
  'left_git_unreadable',
  'left_mapped_drive_unverifiable',
  'left_host_path_conflict',
  'left_move_path_duplicate',
  'left_saved_state_blocked',
  'left_shared_automation_blocked',
  'left_saved_state_clash',
  'left_outside_workspace_tabs',
  /** Already on the host with no move to show for it, so no move takes the one here. */
  'left_held_by_host',
  /** Given back for the distro's new host; only until the next check. */
  'left_given_back',
  'left_other'
] as const

export const WSL_BRIDGE_HOLD_REASON_VALUES = [
  ...WSL_HOST_FAILURE_REASON_VALUES,
  ...WSL_MOVE_STOPPED_REASON_VALUES,
  ...WSL_MOVE_LEFT_REASON_VALUES,
  /** The saved reasons themselves were damaged. */
  'failures_unreadable'
] as const

/**
 * Why this install's bridge stays on, holds and phones aside, in the order the launch decides it.
 * Telemetry sends the first that applies.
 */
export const WSL_BRIDGE_STAYS_ON_REASON_VALUES = [
  /** A launch variable closes the WSL hosts gate, stops automatic moves, or is a QA "off". */
  'launch_variable',
  'policy_block',
  /** The policy says `bridgeOffline: false`. */
  'policy_bridge_on',
  /** No released, packaged build. */
  'dev_build',
  /** The desktop backend owns the store and runs no move orchestrator. */
  'backend_owner',
  'server_mode',
  'hosts_setting_off',
  /** The policy's own value for automatic moves, or one downloaded this run, leaves it out. */
  'policy_auto_move',
  /** The code's rollout of automatic moves doesn't reach this install. */
  'auto_moves_unreached',
  /** Nothing else keeps it on: the bridge offline rollout doesn't reach this install. */
  'rollout_percent'
] as const

export type WslBridgeStaysOnReason = (typeof WSL_BRIDGE_STAYS_ON_REASON_VALUES)[number]
export type WslMoveStoppedReason = (typeof WSL_MOVE_STOPPED_REASON_VALUES)[number]
export type WslMoveLeftReason = (typeof WSL_MOVE_LEFT_REASON_VALUES)[number]
export type WslBridgeHoldReason = (typeof WSL_BRIDGE_HOLD_REASON_VALUES)[number]
