// The local shell spawn's (local-pty-executable-spawn) and the daemon's (formatPtySpawnError) wrappers.
export const LOCAL_SHELL_WRAPPER = 'Failed to spawn shell "'
export const DAEMON_SHELL_WRAPPER = 'Daemon failed to spawn shell "'
export const DAEMON_CWD = '" with cwd "'
export const WRAPPER_END = '": '

export type SpawnWrapper = { shell: string; cwd?: string; end: number }

/**
 * The spawn wrapper starting at `from`, closed at its first terminator: undefined when none starts
 * there, null when it never closes. Paths are interpolated raw, so one holding a terminator is cut there.
 */
export function readSpawnWrapper(text: string, from: number): SpawnWrapper | null | undefined {
  if (text.startsWith(DAEMON_SHELL_WRAPPER, from)) {
    const shellStart = from + DAEMON_SHELL_WRAPPER.length
    const cwdAt = text.indexOf(DAEMON_CWD, shellStart)
    const endAt = cwdAt === -1 ? -1 : text.indexOf(WRAPPER_END, cwdAt + DAEMON_CWD.length)
    return endAt === -1
      ? null
      : {
          shell: text.slice(shellStart, cwdAt),
          cwd: text.slice(cwdAt + DAEMON_CWD.length, endAt),
          end: endAt + WRAPPER_END.length
        }
  }
  if (text.startsWith(LOCAL_SHELL_WRAPPER, from)) {
    const shellStart = from + LOCAL_SHELL_WRAPPER.length
    const endAt = text.indexOf(WRAPPER_END, shellStart)
    return endAt === -1
      ? null
      : { shell: text.slice(shellStart, endAt), end: endAt + WRAPPER_END.length }
  }
  return undefined
}
