import { getGitErrorText } from '../commands/git-error-text'

export function isForEachRefExcludeUnsupportedError(error: unknown): boolean {
  const output = getGitErrorText(error).toLowerCase()
  return output.includes('unknown option') && output.includes('exclude')
}
