import { isGitUsageExitError } from '../commands/git-command-failure-text'

function getGitErrorText(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return error instanceof Error ? error.message : String(error)
  }
  const values = ['message', 'stderr', 'stdout']
    .map((key) => (error as Record<string, unknown>)[key])
    .filter((value): value is string => typeof value === 'string')
  return values.join('\n')
}

export function isUnsupportedWorktreeListZError(error: unknown): boolean {
  // -z is this command’s only post-baseline flag.
  if (isGitUsageExitError(error)) {
    return true
  }
  return /(?:unknown|invalid|unrecognized) (?:switch|option).*`?-?z'?/i.test(getGitErrorText(error))
}

export function isUnsupportedRevParsePathFormatError(error: unknown): boolean {
  return /(?:unknown|invalid|unrecognized).*(?:--path-format|path-format)/i.test(
    getGitErrorText(error)
  )
}

export function isUnsupportedWorktreeAddLockReasonError(error: unknown): boolean {
  return /\b(?:unknown|invalid|unrecognized) (?:switch|option)[^\r\n]*(?:--)?reason\b/i.test(
    getGitErrorText(error)
  )
}

export function hasUnsupportedRevParsePathFormatEcho(output: string): boolean {
  return output.split(/\r?\n/).some((line) => line.startsWith('--path-format'))
}
