/** One program a PTY runs instead of a shell: no startup command, shell readiness or history. */
export type PtyProgramLaunch = {
  file: string
  /** A string is a prequoted Windows command line, passed to ConPTY as is. */
  args: string[] | string
  /** Host-side only: the files this program runs (the program, a shim's script), for whoever tracks
   *  their use by pid after spawn. Never sent to a daemon. */
  launchedPaths?: string[]
}

const MAX_PROGRAM_FIELD_LENGTH = 32_768
const MAX_PROGRAM_ARGS = 256

/** Wire validation: a malformed program never falls through to a shell spawn. */
export function parsePtyProgramLaunch(value: unknown): PtyProgramLaunch | null {
  if (typeof value !== 'object' || value === null || !('file' in value) || !('args' in value)) {
    return null
  }
  const { file, args } = value
  if (typeof file !== 'string' || file.length === 0 || file.length > MAX_PROGRAM_FIELD_LENGTH) {
    return null
  }
  if (typeof args === 'string') {
    return args.length <= MAX_PROGRAM_FIELD_LENGTH ? { file, args } : null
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

/** What the program runs, for runtime-release tracking: its file, then its argv or `launchedPaths`. */
export function ptyProgramLaunchedPaths(program: PtyProgramLaunch): string[] {
  if (program.launchedPaths) {
    return program.launchedPaths
  }
  return typeof program.args === 'string' ? [program.file] : [program.file, ...program.args]
}
