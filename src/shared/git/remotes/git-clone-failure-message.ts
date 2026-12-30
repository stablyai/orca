import { stripAnsiEscapeSequences } from '../../terminal/protocol/escape/ansi-escape-sequences'
import { isGitConnectionFailure } from './git-access-failure'
import {
  REMOTE_READ_FAILURE_LINE,
  findRemoteReadFailureCause,
  stripCredentialsFromMessage
} from './git-remote-error'
import { iterateLinesFromEnd } from '../../text/line-iteration'

// Noninteractive clones cannot prompt and use keys on the destination host; users may otherwise compare failures to successful client-local clones.
// Exported so the renderer can swap each sentence for its translation; Git's own line stays as Git wrote it.
export const CLONE_HOST_NOTE =
  'The clone runs non-interactively (BatchMode=yes) on the machine that will hold the repository, using the SSH keys and agent on that machine rather than the ones on this computer.'
export const CLONE_SSH_PASSPHRASE_HINT =
  'A passphrase-protected key cannot prompt there, so load it into an agent on that machine (ssh-add) and retry.'
export const CLONE_HOST_KEY_TRUST_HINT =
  'It has not trusted this host key yet — connect once from a shell on that machine to record it in its known_hosts.'
const CLONE_KEY_HINT = `${CLONE_HOST_NOTE} ${CLONE_SSH_PASSPHRASE_HINT}`
const CLONE_HOST_KEY_HINT = `${CLONE_HOST_NOTE} ${CLONE_HOST_KEY_TRUST_HINT}`
export const CLONE_HTTPS_SIGN_IN_HINT =
  "This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, sign in with gh auth login, then run gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"

// Exported so the renderer can recognise this message and translate it around the path, which it keeps exactly as given.
export const CLONE_DESTINATION_EXISTS_LEAD = 'Destination already exists and is not empty'
export const CLONE_DESTINATION_EXISTS_ADVICE =
  '. Clone into a different folder name, delete the existing folder, or add the existing repository instead.'

function formatCloneDestinationExistsMessage(destination: string | null): string {
  const target = destination ? `: ${destination}` : ''
  return `${CLONE_DESTINATION_EXISTS_LEAD}${target}${CLONE_DESTINATION_EXISTS_ADVICE}`
}

// Git quotes the path unescaped, so it may itself contain apostrophes.
const GIT_DESTINATION_EXISTS_LINE =
  /^fatal:\s+destination path '(.+)' already exists and is not an empty directory\.$/s

/** Git's or GCM's refusal to prompt for an HTTPS sign-in under the clone's prompt guard. */
const HTTPS_SIGN_IN_PROMPT_REFUSED =
  /could not read (?:username|password) for '[^']*': terminal prompts disabled|cannot prompt because user interactivity has been disabled/i

/** An ssh(1) diagnostic, i.e. a line only the SSH transport can have produced. */
const SSH_TRANSPORT_DIAGNOSTIC =
  /\bssh|permission denied \(|connection (?:closed|reset|refused|timed out) by/i

/** ssh's own reason it could not connect. */
const SSH_CONNECT_FAILURE_LINE = /^ssh: .+/gm
/** All that is left to say once a jump host failed, e.g. `Connection closed by UNKNOWN port 65535`. */
const SSH_CONNECTION_LOST_LINE = /^(?:[\w ]+: )?Connection /

export function getGitCloneFailureMessage(
  stderr: string,
  options: { clonePath?: string | null } = {}
): string {
  // Strip escapes before redacting: an escape inside a URL would otherwise hide its credentials from the scrubber.
  const scrubbedStderr = stripCredentialsFromMessage(stripAnsiEscapeSequences(stderr))
  return appendCloneTransportGuidance(
    getGitCloneFailureLine(scrubbedStderr, options),
    scrubbedStderr
  )
}

/** Guidance the raw git error omits: where the clone ran, and why nothing could prompt there. */
function appendCloneTransportGuidance(message: string, scrubbedStderr: string): string {
  if (message.includes(CLONE_HOST_NOTE)) {
    return message
  }
  // Keys play no part when the last host ssh tried could not be reached.
  if (isGitConnectionFailure(findSshFailureLine(scrubbedStderr) ?? scrubbedStderr)) {
    return message
  }
  if (/host key verification failed/i.test(scrubbedStderr)) {
    return `${message} ${CLONE_HOST_KEY_HINT}`
  }
  if (/permission denied \(([^)]*publickey[^)]*)\)/i.test(scrubbedStderr)) {
    return `${message} ${CLONE_KEY_HINT}`
  }
  if (HTTPS_SIGN_IN_PROMPT_REFUSED.test(scrubbedStderr)) {
    return `${message} ${CLONE_HTTPS_SIGN_IN_HINT}`
  }
  // Git’s HTTP helper shares this diagnostic; append key/agent guidance only with independent SSH evidence.
  return /could not read from remote repository/i.test(scrubbedStderr) &&
    SSH_TRANSPORT_DIAGNOSTIC.test(scrubbedStderr)
    ? `${message} ${CLONE_HOST_NOTE}`
    : message
}

function getGitCloneFailureLine(
  scrubbedStderr: string,
  options: { clonePath?: string | null }
): string {
  let fallbackLine: string | null = null

  for (const rawLine of iterateLinesFromEnd(scrubbedStderr)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    fallbackLine ??= line
    const fatalIndex = line.indexOf('fatal:')
    if (fatalIndex !== -1) {
      const fatalLine = line.slice(fatalIndex)
      return fatalLine === REMOTE_READ_FAILURE_LINE
        ? formatRemoteReadFailure(findSshFailureLine(scrubbedStderr))
        : formatGitCloneFailureLine(fatalLine, options)
    }
    const errorIndex = line.indexOf('error:')
    if (errorIndex !== -1) {
      return formatGitCloneFailureLine(line.slice(errorIndex), options)
    }
  }

  return formatGitCloneFailureLine(fallbackLine ?? 'unknown error', options)
}

function formatRemoteReadFailure(cause: string | null): string {
  if (cause === null) {
    return REMOTE_READ_FAILURE_LINE
  }
  // Phones, older ones too, recognise a refusal by Git's closing line.
  return isGitConnectionFailure(cause) ? cause : `${cause} ${REMOTE_READ_FAILURE_LINE}`
}

/** Git's closing line names no reason; ssh or the server printed it earlier. */
function findSshFailureLine(scrubbedStderr: string): string | null {
  const before = scrubbedStderr.slice(0, scrubbedStderr.lastIndexOf(REMOTE_READ_FAILURE_LINE))
  const cause = findRemoteReadFailureCause(before)
  const connectFailure = before.match(SSH_CONNECT_FAILURE_LINE)?.at(-1)
  if (cause === null || connectFailure === undefined) {
    return cause
  }
  // A ProxyCommand may try several hosts; the last one it tried decides.
  return SSH_CONNECTION_LOST_LINE.test(cause) ||
    before.lastIndexOf(connectFailure) > before.lastIndexOf(cause)
    ? connectFailure
    : cause
}

function formatGitCloneFailureLine(line: string, options: { clonePath?: string | null }): string {
  const destinationMatch = line.match(GIT_DESTINATION_EXISTS_LINE)
  if (destinationMatch || /repository exists/i.test(line)) {
    const destination = options.clonePath?.trim() || destinationMatch?.[1] || null
    return formatCloneDestinationExistsMessage(destination)
  }
  return line
}
