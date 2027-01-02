/** With the pause reason `terminal_stop`: what kept a workspace awake. Telemetry sends it as is. */
export const WSL_MOVE_TERMINAL_STOP_CAUSE_VALUES = [
  /** A terminal still ran after its stop was refused or failed, or its last save ran out of time. */
  'stop_failed',
  /** Its stop was confirmed, but the terminal service still listed it. */
  'still_listed',
  /** Its last output could not be saved, so it was left running. */
  'history_not_written',
  'list_unavailable',
  'workspace_ambiguous',
  'host_unresolved',
  'turn_timeout',
  /** Several workspaces, for different causes. */
  'mixed',
  'other'
] as const

export type WslMoveTerminalStopCause = (typeof WSL_MOVE_TERMINAL_STOP_CAUSE_VALUES)[number]
