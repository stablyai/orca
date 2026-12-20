import { stripAnsiEscapeSequences } from '../../terminal/protocol/escape/ansi-escape-sequences'
import { stripCredentialsFromMessage } from './git-remote-error'

// Noninteractive clones cannot prompt and use keys on the destination host; users may otherwise compare failures to successful client-local clones.
const CLONE_HOST_NOTE =
  'The clone runs non-interactively (BatchMode=yes) on the machine that will hold the repository, using the SSH keys and agent on that machine rather than the ones on this computer.'
const CLONE_KEY_HINT = `${CLONE_HOST_NOTE} A passphrase-protected key cannot prompt there, so load it into an agent on that machine (ssh-add) and retry.`
const CLONE_HOST_KEY_HINT = `${CLONE_HOST_NOTE} It has not trusted this host key yet — connect once from a shell on that machine to record it in its known_hosts.`
const CLONE_HTTPS_SIGN_IN_HINT =
  "This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"

/** Git's or GCM's refusal to prompt for an HTTPS sign-in under the clone's prompt guard. */
const HTTPS_SIGN_IN_PROMPT_REFUSED =
  /could not read (?:username|password) for .*terminal prompts disabled|cannot prompt because user interactivity has been disabled/i

/** An ssh(1) diagnostic, i.e. a line only the SSH transport can have produced. */
const SSH_TRANSPORT_DIAGNOSTIC =
  /\bssh|permission denied \(|connection (?:closed|reset|refused|timed out) by/i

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
      return formatGitCloneFailureLine(line.slice(fatalIndex), options)
    }
    const errorIndex = line.indexOf('error:')
    if (errorIndex !== -1) {
      return formatGitCloneFailureLine(line.slice(errorIndex), options)
    }
  }

  return formatGitCloneFailureLine(fallbackLine ?? 'unknown error', options)
}

function* iterateLinesFromEnd(value: string): Generator<string> {
  let lineEnd = value.length
  let index = value.length - 1

  while (index >= 0) {
    const code = value.charCodeAt(index)
    if (code !== 10 && code !== 13) {
      index--
      continue
    }

    const delimiterStart =
      code === 10 && index > 0 && value.charCodeAt(index - 1) === 13 ? index - 1 : index
    yield value.slice(index + 1, lineEnd)
    lineEnd = delimiterStart
    index = delimiterStart - 1
  }

  yield value.slice(0, lineEnd)
}

function formatGitCloneFailureLine(line: string, options: { clonePath?: string | null }): string {
  const destinationMatch = line.match(
    /^fatal:\s+destination path '([^']+)' already exists and is not an empty directory\.$/
  )
  if (destinationMatch || /repository exists/i.test(line)) {
    const destination = options.clonePath?.trim() || destinationMatch?.[1] || null
    const target = destination ? `: ${destination}` : ''
    return `Destination already exists and is not empty${target}. Clone into a different folder name, delete the existing folder, or add the existing repository instead.`
  }
  return line
}
