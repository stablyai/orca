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
 * stop wait, and no signal's handling changes. A subshell's `exit` reports nothing, nor does one
 * the shell would refuse (jobs still running or stopped, or more than one argument); a non-numeric
 * status reports nothing. Register `__orca_wsl_exit_tick` to run before each prompt.
 */
export const POSIX_WSL_SHELL_EXIT_FUNCTION = `  __orca_wsl_exit() {
    __orca_wsl_exit_status=$?
    if [ "$#" -gt 1 ]; then
      builtin exit "$@"
      return
    fi
    [ "$#" -eq 0 ] || __orca_wsl_exit_status=$1
    local __orca_wsl_exit_jobs
    __orca_wsl_exit_jobs=$(jobs -p)
    if [ "\${BASHPID:-}" = "$$" ] && [ -z "$__orca_wsl_exit_jobs" ]; then
      case $__orca_wsl_exit_status in
        ''|*[!0-9]*) ;;
        *) ${wslShellExitMarkerPrintf('"$__orca_wsl_exit_status"')} ;;
      esac
    elif [ -n "$__orca_wsl_exit_jobs" ]; then
      # With stopped jobs bash exits only if the builtin just before was exit or jobs; this function's
      # own commands come between, so on the attempt right after a refused one, jobs runs last.
      [ "\${__orca_wsl_exit_refused:-}" != 1 ] || builtin jobs >/dev/null
      __orca_wsl_exit_refused=2
    fi
    builtin exit "$__orca_wsl_exit_status"
  }
  __orca_wsl_exit_tick() {
    case \${__orca_wsl_exit_refused:-} in
      2) __orca_wsl_exit_refused=1 ;;
      *) __orca_wsl_exit_refused= ;;
    esac
  }`
