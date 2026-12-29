/** Owner-unverified hold that every released client knows and matches by substring. */
export const PANE_OWNER_UNVERIFIED_ERROR = 'terminal_pane_owner_unverified'

/**
 * The same hold while a daemon this host never asked may still run the pane. Only this host's own
 * window gets it: quitting that window's Orca is what makes it look for such daemons again.
 */
export const PANE_OWNER_UNASKED_DAEMON_ERROR = `${PANE_OWNER_UNVERIFIED_ERROR}_unasked_daemon`

/** The unasked daemon is this app's own, and it does not answer: only a restart helps. */
export const PANE_OWNER_SILENT_DAEMON_ERROR = `${PANE_OWNER_UNASKED_DAEMON_ERROR}_silent`

/** Runtime callers get the released code: older clients rewrite only it, and their restart cannot reach this host. */
export function withReleasedPaneOwnerCode(message: string): string {
  return message
    .replaceAll(PANE_OWNER_SILENT_DAEMON_ERROR, PANE_OWNER_UNVERIFIED_ERROR)
    .replaceAll(PANE_OWNER_UNASKED_DAEMON_ERROR, PANE_OWNER_UNVERIFIED_ERROR)
}
