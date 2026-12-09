// A shell reports a foreground command a signal ended as 128 + the signal number.
// SIGHUP (1), SIGKILL (9) and SIGTERM (15) end every process at a host power-off, logout or OOM
// kill; none of them is the user quitting the command.
const SIGNAL_TERMINATED_EXIT_CODES: ReadonlySet<number> = new Set([128 + 1, 128 + 9, 128 + 15])

/** Whether a command's exit status says a hangup, kill or terminate signal ended it. */
export function isSignalTerminatedExitCode(exitCode: number | null | undefined): boolean {
  return typeof exitCode === 'number' && SIGNAL_TERMINATED_EXIT_CODES.has(exitCode)
}
