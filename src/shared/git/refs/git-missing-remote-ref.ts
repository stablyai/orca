import { errorMessage } from '../../errors/error-message'

export function isMissingRemoteRefGitError(error: unknown): boolean {
  const message = errorMessage(error)
  const normalized = message.toLowerCase()
  return (
    normalized.includes('could not find remote ref') ||
    normalized.includes("couldn't find remote ref")
  )
}
