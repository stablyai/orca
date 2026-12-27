/**
 * A WSL bridge pane's guest shell prints this OSC 777 with its status when the user's `exit` command
 * ends it. Nothing else prints it (Ctrl-D, a signal, `wsl --terminate`, `wsl --shutdown`), so only
 * that exit lets the host skip the distro-stop confirm window for the pane's exit.
 */
export const WSL_SHELL_EXIT_MARKER_PREFIX = '\x1b]777;orca-shell-exit:'
export const WSL_SHELL_EXIT_MARKER_TERMINATOR = '\x07'

/** POSIX printf of the marker with the status in `$1`'s place; inert outside a WSL guest. */
export function wslShellExitMarkerPrintf(statusExpression: string): string {
  return `printf '\\033]777;orca-shell-exit:%s\\007' ${statusExpression}`
}

/**
 * bash (and bash as sh): `exit` reports its status, then exits with that same status. Only the
 * `exit` command calls it: Ctrl-D, a hangup, TERM or a terminate never do, so those keep the full
 * stop wait, and no signal's handling changes. No report from a subshell, a trap (a user's
 * `trap 'exit 1' HUP` is a hangup), more than one argument or a non-numeric status. With jobs left
 * bash may refuse and take only a second `exit` straight after, with no builtin between: the
 * wrapper then removes itself (only our own `exit` alias, so a user's later alias stays) and ends
 * on the real `exit`, so the next one reaches it directly. In a trap, `$BASH_COMMAND` names the
 * command the trap interrupted, not the wrapper's first line, which is how a trap is told apart.
 * The script carries no comments: its bytes ship in a chunk shared with size-budgeted workers.
 */
export const POSIX_WSL_SHELL_EXIT_FUNCTION = `  __orca_wsl_exit() {
    __orca_wsl_exit_status=$? __orca_wsl_exit_line=$BASH_COMMAND
    if [ "$#" -le 1 ] && [ "\${BASHPID:-}" = "$$" ] && [ -n "$(jobs -p)" ]; then
      unset -f exit 2>/dev/null
      case $(alias exit 2>/dev/null) in *__orca_wsl_exit*) unalias exit ;; esac
      (exit "$__orca_wsl_exit_status")
      exit "$@"
    elif [ "$#" -gt 1 ]; then
      builtin exit "$@"
    else
      [ "$#" -eq 0 ] || __orca_wsl_exit_status=$1
      if [ "\${BASHPID:-}" = "$$" ] &&
        [ "$__orca_wsl_exit_line" = '__orca_wsl_exit_status=$? __orca_wsl_exit_line=$BASH_COMMAND' ]; then
        case $__orca_wsl_exit_status in
          ''|*[!0-9]*) ;;
          *) ${wslShellExitMarkerPrintf('"$__orca_wsl_exit_status"')} ;;
        esac
      fi
      builtin exit "$__orca_wsl_exit_status"
    fi
  }`
