/** A command mark's status for a user's quit: a clean exit, or an interrupt (Ctrl+C). 129, 137,
 *  143 and the rest are signals nobody sent from the pane, like a host power-off's SIGTERM. */
export function isUserQuitExitStatus(exitCode: number | null): boolean {
  return exitCode === 0 || exitCode === 130
}
