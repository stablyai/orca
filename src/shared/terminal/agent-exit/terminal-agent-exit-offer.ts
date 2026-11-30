export type TerminalAgentExitResumeSettings = {
  /** When true (the default), a terminal whose agent crashed, was killed or lost its terminal asks to resume
   *  that conversation; a clean exit only offers it in one quiet line. */
  terminalAgentExitResumePrompt: boolean
}

/** How loudly a terminal offers its exited agent back: a warning that asks, or one quiet line. */
export type TerminalAgentExitOffer = 'ask' | 'offer'

const SIGINT_EXIT_CODE = 130

/** A clean exit, an unknown one, or the user's own Ctrl+C only offers; anything else ended the agent unasked. */
export function terminalAgentExitOffer(exitCode: number | null): TerminalAgentExitOffer {
  return exitCode === null || exitCode === 0 || exitCode === SIGINT_EXIT_CODE ? 'offer' : 'ask'
}
