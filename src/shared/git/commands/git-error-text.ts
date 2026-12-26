import { errorMessage } from '../../errors/error-message'

/** The message and any captured stderr and stdout of a failed git command. */
export function getGitErrorText(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return errorMessage(error)
  }
  const values = ['message', 'stderr', 'stdout']
    .map((key) => (error as Record<string, unknown>)[key])
    .filter((value): value is string => typeof value === 'string')
  return values.join('\n')
}
