import { readGitCommandFailureStderr } from './git-command-failure-text'

/** Git blocks implicit discovery before a command runs when safe.bareRepository=explicit. */
const STRICT_BARE_REPOSITORY_REFUSAL =
  /^fatal: cannot use bare repository '.*' \(safe\.bareRepository is 'explicit'\)$/

/** Match only Git's single-line protected-setting refusal; all other failures keep their cause. */
export function isStrictBareRepositoryRefusal(error: unknown): boolean {
  const stderr = readGitCommandFailureStderr(error)
  if (stderr === null) {
    return false
  }
  const lines = stderr.split(/[\r\n]+/).filter((line) => line.length > 0)
  return lines.length === 1 && STRICT_BARE_REPOSITORY_REFUSAL.test(lines[0])
}
