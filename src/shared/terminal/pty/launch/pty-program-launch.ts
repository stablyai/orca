/** One program a PTY runs instead of a shell: no startup command, shell readiness or history. */
export type PtyProgramLaunch = {
  file: string
  /** A string is a prequoted Windows command line (cmd.exe /d /s /c "…"), passed to ConPTY as is. */
  args: string[] | string
  /** Host-side only: the files this program runs (the program, a shim's script), for whoever tracks
   *  their use by pid after spawn. Never sent to a daemon. */
  launchedPaths?: string[]
}

const MAX_PROGRAM_FIELD_LENGTH = 32_768
const MAX_PROGRAM_ARGS = 256

function isBoundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PROGRAM_FIELD_LENGTH
}

/** Wire validation: a malformed program never falls through to a shell spawn. */
export function parsePtyProgramLaunch(value: unknown): PtyProgramLaunch | null {
  if (typeof value !== 'object' || value === null || !('file' in value) || !('args' in value)) {
    return null
  }
  const { file, args } = value
  if (!isBoundedString(file)) {
    return null
  }
  if (typeof args === 'string') {
    return isBoundedString(args) ? { file, args } : null
  }
  if (
    !Array.isArray(args) ||
    args.length > MAX_PROGRAM_ARGS ||
    !args.every(
      (arg): arg is string => typeof arg === 'string' && arg.length <= MAX_PROGRAM_FIELD_LENGTH
    )
  ) {
    return null
  }
  return { file, args: [...args] }
}
