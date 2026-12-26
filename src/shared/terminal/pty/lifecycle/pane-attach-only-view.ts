/** A window's attach-only view of a pane found no live terminal: main starts it, never the window. */
export const PANE_NOT_LIVE_ERROR = 'terminal_pane_not_live'

/** The host started nothing. A saved command can be submitted for a fresh launch. */
export const RESUME_COMMAND_REQUIRED = 'terminal_resume_command_required'

export function needsResumeCommand(message: string) {
  return message.includes(RESUME_COMMAND_REQUIRED)
}
