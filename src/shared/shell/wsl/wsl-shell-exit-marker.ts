/**
 * A WSL bridge pane's guest shell prints this OSC 777 with its exit status as it exits on its own
 * (`exit`, Ctrl-D). `wsl --terminate` and `wsl --shutdown` kill the shell without running its exit
 * hooks, so only a shell's own exit carries it: the host can then skip the distro-stop confirm
 * window for that pane's exit.
 */
export const WSL_SHELL_EXIT_MARKER_PREFIX = '\x1b]777;orca-shell-exit:'
export const WSL_SHELL_EXIT_MARKER_TERMINATOR = '\x07'

/** POSIX printf of the marker with the status in `$1`'s place; inert outside a WSL guest. */
export function wslShellExitMarkerPrintf(statusExpression: string): string {
  return `printf '\\033]777;orca-shell-exit:%s\\007' ${statusExpression}`
}

/**
 * bash (and bash as sh): the EXIT trap reports the status, unless a hangup ended the shell. A
 * hangup (a terminate's poweroff sweep, or the relay going away) marks itself, restores the
 * default, and re-raises, so the shell still dies of it exactly as before. Interactive shells
 * ignore TERM, so it never ends one. Callers install this only with no user EXIT, HUP or TERM trap.
 */
export const POSIX_WSL_SHELL_EXIT_HOOKS = `  __orca_wsl_shell_exit_marker() {
    [ -n "\${__orca_wsl_signaled:-}" ] || ${wslShellExitMarkerPrintf('"$1"')}
  }
  __orca_wsl_shell_hangup() {
    __orca_wsl_signaled=1
    trap - HUP
    kill -HUP "$$"
  }
  trap '__orca_wsl_shell_exit_marker "$?"' EXIT
  trap '__orca_wsl_shell_hangup' HUP`
