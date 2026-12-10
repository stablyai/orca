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
