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
// A caller's 256 arguments plus the exec helper's mode, separator and target.
const MAX_PROGRAM_ARGS = 259
const EXEC_HELPER_NAME = 'orca-provider-exec'

function isBoundedField(value: string): boolean {
  return value.length <= MAX_PROGRAM_FIELD_LENGTH && !value.includes('\0')
}

function isPosixAbsolute(path: string): boolean {
  return path.startsWith('/')
}

/** What every process owner requires before it starts a program: on POSIX the packaged exec
 *  helper running an absolute file exactly; on Windows an absolute executable. */
export function isExactPtyProgram(
  program: PtyProgramLaunch,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform === 'win32') {
    return /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(program.file)
  }
  if (typeof program.args === 'string') {
    return false
  }
  const [mode, separator, target] = program.args
  return (
    isPosixAbsolute(program.file) &&
    program.file.slice(program.file.lastIndexOf('/') + 1) === EXEC_HELPER_NAME &&
    mode === '--exec-exact' &&
    separator === '--' &&
    typeof target === 'string' &&
    isPosixAbsolute(target)
  )
}

/** Wire validation: a malformed program never falls through to a shell spawn. */
export function parsePtyProgramLaunch(value: unknown): PtyProgramLaunch | null {
  if (typeof value !== 'object' || value === null || !('file' in value) || !('args' in value)) {
    return null
  }
  const { file, args } = value
  if (typeof file !== 'string' || file.length === 0 || !isBoundedField(file)) {
    return null
  }
  if (typeof args === 'string') {
    return isBoundedField(args) ? { file, args } : null
  }
  if (
    !Array.isArray(args) ||
    args.length > MAX_PROGRAM_ARGS ||
    !args.every((arg): arg is string => typeof arg === 'string' && isBoundedField(arg))
  ) {
    return null
  }
  return { file, args: [...args] }
}

/** A create request's program, or null for none. A malformed program, one mixed with shell inputs
 *  or one that isn't exact is refused, never started as a shell. */
export function admitPtyProgram(request: {
  program?: unknown
  command?: string
  historySeed?: unknown
  historySeedTransferId?: unknown
  agentSessionEnsure?: unknown
}): PtyProgramLaunch | null {
  if (request.program === undefined) {
    return null
  }
  const program = parsePtyProgramLaunch(request.program)
  const mixesShellInputs =
    Boolean(request.command) ||
    request.historySeed !== undefined ||
    request.historySeedTransferId !== undefined ||
    request.agentSessionEnsure !== undefined
  if (!program || mixesShellInputs || !isExactPtyProgram(program)) {
    throw new Error('Invalid program spawn')
  }
  return program
}

/** What the program runs, for runtime-release tracking: its file, then its argv or `launchedPaths`. */
export function ptyProgramLaunchedPaths(program: PtyProgramLaunch): string[] {
  if (program.launchedPaths) {
    return program.launchedPaths
  }
  return typeof program.args === 'string' ? [program.file] : [program.file, ...program.args]
}
