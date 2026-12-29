import { getGitErrorText } from '../commands/git-error-text'
import { errorMessage } from '../../errors/error-message'

export function isForEachRefExcludeUnsupportedError(error: unknown): boolean {
  const output = getGitErrorText(error).toLowerCase()
  return output.includes('unknown option') && output.includes('exclude')
}

export function isWorktreePathFieldUnsupported(error: unknown): boolean {
  // A failed command can echo the format string. Only Git's diagnostic identifies a missing field.
  const stderr = typeof error === 'object' && error !== null && 'stderr' in error && error.stderr
  return /^fatal: unknown field name: worktreepath\r?$/m.test(
    typeof stderr === 'string' && stderr ? stderr : errorMessage(error)
  )
}
