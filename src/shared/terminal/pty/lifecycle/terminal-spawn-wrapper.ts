// The local shell spawn's (local-pty-executable-spawn) and the daemon's (formatPtySpawnError) wrappers.
export const LOCAL_SHELL_WRAPPER = 'Failed to spawn shell "'
export const DAEMON_SHELL_WRAPPER = 'Daemon failed to spawn shell "'
export const DAEMON_CWD = '" with cwd "'
export const WRAPPER_END = '": '

export type SpawnWrapper = { shell: string; cwd?: string; end: number }

/**
 * The spawn wrapper starting at `from` on one line: undefined when none starts there, null when it
 * never closes or its paths are ambiguous. Hosts interpolate paths raw, so a terminator anywhere
 * after the first, or a quote inside a daemon path, leaves no telling where a path ends.
 */
export function readSpawnWrapper(line: string, from: number): SpawnWrapper | null | undefined {
  if (line.startsWith(DAEMON_SHELL_WRAPPER, from)) {
    const shellStart = from + DAEMON_SHELL_WRAPPER.length
    const cwdAt = line.indexOf(DAEMON_CWD, shellStart)
    const endAt = cwdAt === -1 ? -1 : line.indexOf(WRAPPER_END, cwdAt + DAEMON_CWD.length)
    if (endAt === -1) {
      return null
    }
    const shell = line.slice(shellStart, cwdAt)
    const cwd = line.slice(cwdAt + DAEMON_CWD.length, endAt)
    const end = endAt + WRAPPER_END.length
    return shell.includes('"') ||
      cwd.includes('"') ||
      line.includes(WRAPPER_END, end) ||
      line.includes(DAEMON_CWD, end)
      ? null
      : { shell, cwd, end }
  }
  if (line.startsWith(LOCAL_SHELL_WRAPPER, from)) {
    const shellStart = from + LOCAL_SHELL_WRAPPER.length
    const endAt = line.indexOf(WRAPPER_END, shellStart)
    const end = endAt + WRAPPER_END.length
    return endAt === -1 || line.includes(WRAPPER_END, end)
      ? null
      : { shell: line.slice(shellStart, endAt), end }
  }
  return undefined
}
