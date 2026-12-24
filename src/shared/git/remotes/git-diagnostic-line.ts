import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'

// Why: Git prints the cause first; later fatal:/error: lines and advice name no cause.
// fetch.c wraps "try running\n 'git remote prune <remote>' ..." onto a second line, so keep that remedy.
// Git pull's missing-ref diagnostic is two lines, with neither line prefixed.
const GIT_DIAGNOSTIC_LINE_PATTERN =
  /^(?:(?:fatal|error):(?:.*; try running\r?\n(?=[ \t]))?.*|Your configuration specifies to merge with the ref '[^\r\n]+'\r?\nfrom the remote, but no such ref was fetched\.$)/gm
// Why: remote.c wraps "not a full refname (i.e.," mid-clause.
const WRAPPED_CLAUSE_TAIL_PATTERN = /\s\([^()\s]*,$/
// Why: Git Credential Manager prints this ahead of Git's own error.
const CREDENTIAL_STORE_NOISE_LINE = 'fatal: No credential store has been selected.'
// Why: ssh prints the cause unprefixed before this line, among follow-ups and notices (gitlab-shell banner, known-hosts, post-quantum).
const REMOTE_READ_FAILURE_LINE = 'fatal: Could not read from remote repository.'
export const REMOTE_READ_FAILURE_CAUSE_PATTERN =
  /^(?:ERROR:|Received disconnect|(?:\S+: )?Permission denied|Host key verification failed)/
const REMOTE_READ_FAILURE_NOISE_LINE_PATTERN =
  /^(?:(?:remote:)?[\s=]*|Warning: Permanently added .*|\*\* .*)$/
// Why: bound work and output against hostile multi-MB stderr.
const DIAGNOSTIC_STDERR_TAIL_MAX_CHARS = 64 * 1024
const DIAGNOSTIC_LINE_MAX_CHARS = 500

export function extractDiagnosticLine(message: string): string {
  // Why: one line only; the full blob risks leaking local paths/env to the UI.
  const stderr = stderrTail(message)
  const line = (findDiagnosticLine(stderr) ?? lastNonEmptyLine(stderr) ?? '')
    .replace(WRAPPED_CLAUSE_TAIL_PATTERN, '')
    .trimEnd()
  return limitDiagnosticLine(line)
}

export function limitDiagnosticLine(line: string): string {
  return line.length > DIAGNOSTIC_LINE_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(line, DIAGNOSTIC_LINE_MAX_CHARS).trimEnd()}...`
    : line
}

// Why: a window that starts mid-line would offer a fragment as the cause.
export function stderrTail(message: string): string {
  if (message.length <= DIAGNOSTIC_STDERR_TAIL_MAX_CHARS) {
    return message
  }
  const tail = sliceTailAtCodeUnitLimit(message, DIAGNOSTIC_STDERR_TAIL_MAX_CHARS)
  return tail.slice(tail.indexOf('\n') + 1)
}

export function findDiagnosticLine(stderr: string): string | null {
  let credentialStoreLine: string | null = null
  for (const diagnostic of stderr.matchAll(GIT_DIAGNOSTIC_LINE_PATTERN)) {
    const line = diagnostic[0].replace(/\r?\n\s*/, ' ').trim()
    if (line === CREDENTIAL_STORE_NOISE_LINE) {
      credentialStoreLine = line
      continue
    }
    if (line === REMOTE_READ_FAILURE_LINE) {
      return findRemoteReadFailureCause(stderr.slice(0, diagnostic.index)) ?? line
    }
    return line
  }
  return credentialStoreLine
}

function findRemoteReadFailureCause(stderrBefore: string): string | null {
  let lastLine: string | null = null
  for (const rawLine of iterateLinesFromEnd(stderrBefore)) {
    const line = rawLine.trim()
    if (line.startsWith('Command failed:')) {
      break
    }
    if (REMOTE_READ_FAILURE_CAUSE_PATTERN.test(line)) {
      return line
    }
    if (lastLine === null && !REMOTE_READ_FAILURE_NOISE_LINE_PATTERN.test(line)) {
      lastLine = line
    }
  }
  return lastLine
}

function lastNonEmptyLine(message: string): string | null {
  for (const rawLine of iterateLinesFromEnd(message)) {
    const line = rawLine.trim()
    if (line.length > 0) {
      return line
    }
  }
  return null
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
