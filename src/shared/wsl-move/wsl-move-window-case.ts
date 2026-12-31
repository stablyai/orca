/** Why the window could not be asked which terminals sleep. Telemetry sends these as they are. */
export const WSL_MOVE_WINDOW_CASE_VALUES = [
  'no_window',
  // Its page was still loading, or had crashed, for the whole wait.
  'page_not_ready',
  'page_crashed',
  'no_answer',
  'page_error'
] as const

export type WslMoveWindowCase = (typeof WSL_MOVE_WINDOW_CASE_VALUES)[number]
