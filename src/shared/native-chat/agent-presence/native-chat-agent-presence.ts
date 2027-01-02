/** A terminal chat's agent that is no longer running in its pane. */
export type NativeChatAgentExit = {
  /** Local clock of the observation, so later hook evidence can be ordered after it. */
  at: number
  /** The shell's report of the agent command's exit; null when the shell gave none. */
  exitCode: number | null
  /** The conversation the agent left; a restart into another one starts from scratch. */
  sessionId: string | null
  /** That conversation's transcript, which some agents need to resume it. */
  transcriptPath?: string
}

export type NativeChatAgentPresence = {
  exit: NativeChatAgentExit | null
  /** An agent came back after an exit; holds the conversation the exited one had. */
  restartFrom: { sessionId: string | null; transcriptPath?: string } | null
  /** The shell-foreground report a restart outran, by its exit code and 133;D report: while it stays up it
   *  can't pause the live agent again; any later report is a new exit. */
  staleGone?: { exitCode: number | null; shellReturn?: number }
}

export type NativeChatAgentPresenceObservation = {
  /** The pane's shell is in the foreground again, so typed text would reach the shell. */
  agentGone: boolean
  /** Fresh evidence that an agent runs in the pane now. */
  agentRunning: boolean
  /** The pane's agent was suspended (Ctrl+Z) and has not come back; nothing since is its exit. */
  suspended?: boolean
  exitCode?: number | null
  /** Which 133;D report the shell-foreground evidence follows, when the pane counts them. */
  shellReturn?: number
  sessionId: string | null
  transcriptPath?: string | null
  /** The host saw `sessionId` exit itself, so a different one than the exit shown ended since. */
  hostNamedExit?: boolean
  now: number
}

export const NATIVE_CHAT_AGENT_PRESENT: NativeChatAgentPresence = { exit: null, restartFrom: null }

/** Ctrl+Z, `kill -STOP` and background terminal reads or writes stop an agent without ending it; the shell reports
 *  128 + SIGTSTP, SIGSTOP, SIGTTIN or SIGTTOU, numbered 20, 19, 21, 22 on Linux and 18, 17, 21, 22 on macOS. The
 *  other signals in 17-19 (SIGCHLD, SIGCONT) never end a process, so the union names no real exit. */
const SUSPENDED_AGENT_EXIT_CODES: ReadonlySet<number> = new Set([145, 146, 147, 148, 149, 150])

/** The agent is stopped, not gone: offering to resume it would run its session twice. */
export function isSuspendedAgentExitCode(exitCode: number | null | undefined): boolean {
  return exitCode != null && SUSPENDED_AGENT_EXIT_CODES.has(exitCode)
}

/** Unknown evidence keeps the previous answer; the same answer returns the same object. */
export function nextNativeChatAgentPresence(
  previous: NativeChatAgentPresence,
  observation: NativeChatAgentPresenceObservation
): NativeChatAgentPresence {
  const exitCode = observation.exitCode ?? null
  if (observation.suspended && !observation.agentRunning) {
    // Any exit still shown predates this suspension: the agent is stopped, not gone. Unless it is that same session
    // (or the exit named none to offer), a successor was stopped, so the exited one stays offered as the previous one.
    if (!previous.exit) {
      return previous
    }
    const { sessionId, transcriptPath } = previous.exit
    return sessionId === null || sessionId === observation.sessionId
      ? { ...previous, exit: null }
      : {
          ...previous,
          exit: null,
          restartFrom: { sessionId, ...(transcriptPath ? { transcriptPath } : {}) }
        }
  }
  // A suspended agent still holds its session; it comes back with `fg`, not a restart.
  const agentGone = observation.agentGone && !isSuspendedAgentExitCode(exitCode)
  // Fresh running evidence after the exit wins over a shell-foreground report that hasn't moved since.
  if (previous.exit && observation.agentRunning) {
    const { sessionId, transcriptPath } = previous.exit
    return {
      exit: null,
      restartFrom: { sessionId, ...(transcriptPath ? { transcriptPath } : {}) },
      ...(agentGone ? { staleGone: { exitCode, shellReturn: observation.shellReturn } } : {})
    }
  }
  if (agentGone) {
    if (
      previous.staleGone &&
      previous.staleGone.exitCode === exitCode &&
      previous.staleGone.shellReturn === observation.shellReturn
    ) {
      return previous
    }
    const newerExit =
      observation.hostNamedExit === true &&
      observation.sessionId !== null &&
      observation.sessionId !== previous.exit?.sessionId
    if (!previous.exit || newerExit) {
      return {
        exit: {
          at: observation.now,
          exitCode,
          sessionId: observation.sessionId,
          ...(observation.transcriptPath ? { transcriptPath: observation.transcriptPath } : {})
        },
        restartFrom: null
      }
    }
    return previous.exit.exitCode === null && exitCode !== null
      ? { ...previous, exit: { ...previous.exit, exitCode } }
      : previous
  }
  if (previous.staleGone) {
    const { staleGone: _stale, ...rest } = previous
    return rest
  }
  return previous
}

/** A restart is a new conversation only when both sides name theirs and the names differ. */
export function isNativeChatRestartNewConversation(
  restartFrom: NativeChatAgentPresence['restartFrom'],
  sessionId: string | null
): boolean {
  return (
    restartFrom !== null &&
    restartFrom.sessionId !== null &&
    sessionId !== null &&
    restartFrom.sessionId !== sessionId
  )
}

const SIGNAL_NAMES: Readonly<Record<number, string>> = {
  1: 'SIGHUP',
  2: 'SIGINT',
  3: 'SIGQUIT',
  4: 'SIGILL',
  6: 'SIGABRT',
  8: 'SIGFPE',
  9: 'SIGKILL',
  11: 'SIGSEGV',
  13: 'SIGPIPE',
  15: 'SIGTERM'
}

/** POSIX shells report a signal death as 128 + the signal number. */
function nativeChatAgentExitSignal(exitCode: number | null): string | null {
  return exitCode !== null && exitCode > 128 ? (SIGNAL_NAMES[exitCode - 128] ?? null) : null
}

export type NativeChatAgentExitWording =
  | { kind: 'plain' }
  | { kind: 'code'; code: number }
  | { kind: 'signal'; code: number; signal: string }
  /** SIGKILL is most often the kernel's out-of-memory killer. */
  | { kind: 'killed'; code: number }

export function nativeChatAgentExitWording(exitCode: number | null): NativeChatAgentExitWording {
  if (exitCode === null) {
    return { kind: 'plain' }
  }
  const signal = nativeChatAgentExitSignal(exitCode)
  if (signal === 'SIGKILL') {
    return { kind: 'killed', code: exitCode }
  }
  return signal ? { kind: 'signal', code: exitCode, signal } : { kind: 'code', code: exitCode }
}
