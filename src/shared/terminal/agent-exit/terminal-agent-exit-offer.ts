export type TerminalAgentExitResumeSettings = {
  /** When true (the default), a terminal whose agent crashed, was killed or lost its terminal asks to resume
   *  that conversation; a clean exit only offers it in one quiet line. */
  terminalAgentExitResumePrompt: boolean
}

/** How a terminal offers its exited agent back: a warning that asks, one quiet line, or nothing. */
export type TerminalAgentExitOffer = 'ask' | 'offer' | 'none'

/** The user's own Ctrl+C: POSIX shells report 128 + SIGINT; Windows reports STATUS_CONTROL_C_EXIT, signed or not. */
const USER_INTERRUPT_EXIT_CODES: ReadonlySet<number> = new Set([130, -1073741510, 3221225786])
/** Ctrl+Z and background reads/writes stop the agent without ending it: 128 + SIGTSTP, SIGTTIN, SIGTTOU. */
const SUSPENDED_EXIT_CODES: ReadonlySet<number> = new Set([148, 149, 150])

/** A suspended agent still lives, so resuming it would start a second copy of its session; a clean exit, an
 *  unknown one or the user's Ctrl+C only offers; anything else ended the agent unasked. */
export function terminalAgentExitOffer(exitCode: number | null): TerminalAgentExitOffer {
  if (exitCode !== null && SUSPENDED_EXIT_CODES.has(exitCode)) {
    return 'none'
  }
  return exitCode === null || exitCode === 0 || USER_INTERRUPT_EXIT_CODES.has(exitCode)
    ? 'offer'
    : 'ask'
}
