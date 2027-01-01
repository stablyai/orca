/** A window's attach-only view of a pane found no live terminal: main starts it, never the window. */
export const PANE_NOT_LIVE_ERROR = 'terminal_pane_not_live'

/** The host started nothing. A saved command can be submitted for a fresh launch. */
export const KEPT_CLAUDE_CREATE = 'terminal.keptClaudeCreate.v1'
export const RESUME_COMMAND_REQUIRED =
  'This conversation is saved. Reopen it from History to resume on its saved account.'
export const resumeAccountErrors = {
  removed: 'The account for this conversation was removed. Choose another account to resume.',
  signed_out: 'Sign in to the saved account on the computer running this terminal, then try again.',
  cannot_check: 'Orca could not verify the saved account. Check the account and try again.'
}

export function needsResumeCommand(message: string) {
  return (
    message.includes(RESUME_COMMAND_REQUIRED) ||
    message.includes('terminal_resume_command_required')
  )
}

/** A start refused because the conversation's own account could not be used. */
export function isResumeAccountFailure(reason: string | undefined): boolean {
  return Object.values(resumeAccountErrors).some((sentence) => sentence === reason)
}

/** One of those the pane's title bar explains; the other keeps its ordinary notice. */
export function isKeptResumeFailure(reason: string | undefined): boolean {
  return isResumeAccountFailure(reason) && reason !== resumeAccountErrors.cannot_check
}
