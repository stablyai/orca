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

export type WslMovePauseReason = (typeof WSL_MOVE_PAUSE_REASON_VALUES)[number]
