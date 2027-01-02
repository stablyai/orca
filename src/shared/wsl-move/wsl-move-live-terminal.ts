/** With the pause reason `terminals_live`: which terminal was still open. Telemetry sends it as is. */
export const WSL_MOVE_LIVE_TERMINAL_VALUES = [
  'floating',
  /** Of a project that stays, with its shell in a moved folder. */
  'other_project',
  /** Of a moved workspace, by Orca's own records, right after its Sleep. */
  'moved_recorded',
  /** Of a moved workspace, in the terminal service's list. */
  'moved_listed',
  /** Of no workspace Orca can name, such as a sign-in terminal. */
  'no_owner',
  'mixed'
] as const

export type WslMoveLiveTerminalKind = (typeof WSL_MOVE_LIVE_TERMINAL_VALUES)[number]
