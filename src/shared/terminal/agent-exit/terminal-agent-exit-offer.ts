import {
  isSuspendedAgentExitCode,
  isUserInterruptExitCode
} from '../../native-chat/agent-presence/native-chat-agent-presence'

export type TerminalAgentExitResumeSettings = {
  /** When true (the default), a terminal whose agent crashed, was killed or lost its terminal asks to resume
   *  that conversation; a clean exit only offers it in one quiet line. */
  terminalAgentExitResumePrompt: boolean
}

/** How a terminal offers its exited agent back: a warning that asks, one quiet line, or nothing. */
export type TerminalAgentExitOffer = 'ask' | 'offer' | 'none'

/** A suspended agent still lives, so resuming it would start a second copy of its session; a clean exit, an
 *  unknown one or the user's Ctrl+C only offers; anything else ended the agent unasked. */
export function terminalAgentExitOffer(exitCode: number | null): TerminalAgentExitOffer {
  if (isSuspendedAgentExitCode(exitCode)) {
    return 'none'
  }
  return exitCode === null || exitCode === 0 || isUserInterruptExitCode(exitCode) ? 'offer' : 'ask'
}
