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

// Lines Git and SSH print only when no connection was made.
const CONNECTION_FAILURE_LINE =
  /^(?:fatal: unable to access '[^'\n]*': (?:could not resolve host: |failed to connect to )|ssh: (?:could not resolve hostname |connect to host \S+ port \d+: ))/im
const PROXY_DNS_FAILURE_LINE = /^fatal: unable to access '[^'\n]*': could not resolve proxy: /im
const SSH_BANNER_FAILURE_LINE =
  /^(?:(?:kex|ssh)_exchange_identification: |Connection timed out during banner exchange)/im
// A refused jump host or ProxyCommand also breaks the outer banner exchange.
const SSH_REFUSAL =
  /Permission denied \(|Host key verification failed|Too many authentication failures/i

export function isGitProxyDnsFailure(error: string): boolean {
  return PROXY_DNS_FAILURE_LINE.test(error)
}

export function isGitConnectionFailure(error: string): boolean {
  return (
    CONNECTION_FAILURE_LINE.test(error) ||
    isGitProxyDnsFailure(error) ||
    (SSH_BANNER_FAILURE_LINE.test(error) && !SSH_REFUSAL.test(error))
  )
}

/** A Git download that failed because the repository is missing or this host's Git couldn't sign in to it. */
export function isGitAccessFailure(error: string): boolean {
  // Git ends a failed SSH connection with the same line about access rights as a refused key.
  if (isGitConnectionFailure(error)) {
    return false
  }
  const detail = stripCredentialsFromMessage(error)
  return ACCESS_PATTERNS.some((pattern) => pattern.test(detail))
}
