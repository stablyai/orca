// The local shell spawn's (local-pty-executable-spawn) and the daemon's (formatPtySpawnError) wrappers.
export const LOCAL_SHELL_WRAPPER = 'Failed to spawn shell "'
export const DAEMON_SHELL_WRAPPER = 'Daemon failed to spawn shell "'
export const DAEMON_CWD = '" with cwd "'
export const WRAPPER_END = '": '

export type SpawnWrapper = { shell: string; cwd?: string; end: number }

/**
 * The spawn wrapper starting at `from`: undefined when none starts there, null when it never closes
 * or its paths are ambiguous. Hosts interpolate paths raw, so a terminator anywhere later in the
 * text, or a quote inside a daemon path, leaves no telling where a path ends.
 */
export function readSpawnWrapper(text: string, from: number): SpawnWrapper | null | undefined {
  if (text.startsWith(DAEMON_SHELL_WRAPPER, from)) {
    const shellStart = from + DAEMON_SHELL_WRAPPER.length
    const cwdAt = text.indexOf(DAEMON_CWD, shellStart)
    const endAt = cwdAt === -1 ? -1 : text.indexOf(WRAPPER_END, cwdAt + DAEMON_CWD.length)
    if (endAt === -1) {
      return null
    }
    const shell = text.slice(shellStart, cwdAt)
    const cwd = text.slice(cwdAt + DAEMON_CWD.length, endAt)
    const end = endAt + WRAPPER_END.length
    return shell.includes('"') ||
      cwd.includes('"') ||
      text.includes(WRAPPER_END, end) ||
      text.includes(DAEMON_CWD, end)
      ? null
      : { shell, cwd, end }
  }
  if (text.startsWith(LOCAL_SHELL_WRAPPER, from)) {
    const shellStart = from + LOCAL_SHELL_WRAPPER.length
    const endAt = text.indexOf(WRAPPER_END, shellStart)
    const end = endAt + WRAPPER_END.length
    return endAt === -1 || text.includes(WRAPPER_END, end)
      ? null
      : { shell: text.slice(shellStart, endAt), end }
  }
  return undefined
}
