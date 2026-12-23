import { stripCredentialsFromMessage } from './git-remote-error'

// Why "not found" counts: GitHub and GitLab answer a private repository without access as missing.
const ACCESS_PATTERNS = [
  /could not read (Username|Password)/i,
  /terminal prompts disabled/i,
  /Authentication failed/i,
  /HTTP Basic: Access denied/i,
  /Invalid username or password/i,
  /unable to get password/i,
  /The requested URL returned error: 40[134]/i,
  /Permission denied \(publickey/i,
  /Host key verification failed/i,
  /Could not read from remote repository/i,
  /Repository not found/i,
  /repository '[^']*' not found/i,
  /The project you were looking for could not be found/i
]

/** A Git download that failed because the repository is missing or this host's Git couldn't sign in to it. */
export function isGitAccessFailure(error: string): boolean {
  const detail = stripCredentialsFromMessage(error)
  return ACCESS_PATTERNS.some((pattern) => pattern.test(detail))
}
