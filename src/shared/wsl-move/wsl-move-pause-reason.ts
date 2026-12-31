import { AGENT_SESSION_MOVE_PAUSE_REFUSALS } from '../agent-session/lifecycle/stopping/agent-session-workspace-sleep'

/** Why a move could not pause its projects' terminals and chats. Telemetry sends these as they are. */
export const WSL_MOVE_PAUSE_REASON_VALUES = [
  ...AGENT_SESSION_MOVE_PAUSE_REFUSALS,
  'chat_unproven',
  'terminal_stop',
  'workspace_not_found',
  'terminals_changed',
  'terminals_live',
  'exit_unknown_terminal',
  'exit_outside_daemon',
  'exit_daemon_silent',
  'exit_other_daemon',
  'exit_unverifiable',
  'window',
  'other'
] as const

/** With `workspace_not_found`: why the workspace could not be taken as gone. Sent as they are. */
export const WSL_MOVE_MISSING_WORKSPACE_REASON_VALUES = [
  /** Git lists it but Orca's lookup missed it (say, a slow listing), or, for a project saved through
   *  a link, its real folder was not paused or has a running terminal. */
  'listed_by_git',
  'listing_failed',
  'marker_unreadable',
  'folder_unreadable',
  'still_saved',
  'unknown_id',
  'terminal_running',
  'terminals_unlisted'
] as const

export type WslMoveMissingWorkspaceReason =
  (typeof WSL_MOVE_MISSING_WORKSPACE_REASON_VALUES)[number]

export type WslMovePauseReason = (typeof WSL_MOVE_PAUSE_REASON_VALUES)[number]
