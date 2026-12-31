import { stripAnsiEscapeSequences } from '../../terminal/protocol/escape/ansi-escape-sequences'
import { isPushHookFailure } from '../../source-control/recovery/source-control-push-failure'
import { findRemoteRejection } from './git-push-remote-rejection'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'
import { iterateLinesFromEnd } from '../../text/line-iteration'

// Why: strip `user:password@` on any scheme, but a lone `user@` only on HTTP(S) — SSH's git@host user-info is required, so stripping breaks the URL.
// Empty sides and email usernames stop at quotes and angle brackets so a match cannot run into neighbouring text.
const URL_USERPASS_PATTERN = /(?:[^\s/@:?#]+:[^\s/?#]+|[^\s/?#:"<>]*:[^\s/?#"<>]*)@/y
const HTTPS_TOKEN_URL_PATTERN = /(https?:\/\/)(?:[^\s/?#"<>]+|[^\s/@:?#]+)@/gi
const SUBMODULE_PUSH_FAILURE_PATTERN = /Unable to push submodule ['"](.+?)['"]/i
const SUBMODULE_PUSH_FAILURE_SENTINEL_PATTERN =
  /failed to push all needed submodules|Unable to push submodule/i
const STALE_LEASE_REJECTION_PATTERN = /^[ \t]*![ \t]+\[rejected\][^\r\n]*\(stale info\)[ \t]*$/m
const SUBMODULE_REMOTE_CHANGED_PATTERN =
  /non-fast-forward|fetch first|updates were rejected|remote contains work that you do not have/i
const NORMALIZED_SUBMODULE_PUSH_FAILURE_PATTERN =
  /(?:^|:\s)((?:Submodule '([^'\n]+)'|A submodule) (?:(has remote changes)\. Pull inside the submodule, then try again\.|could not be pushed\. Resolve the submodule push error, then try again\.))(?:$|\s)/i
const DIVERGENT_PULL_RECONCILIATION_PATTERN =
  /Need to specify how to reconcile divergent branches|divergent branches and need to specify how to reconcile them/i
// Why: these args already pin a reconcile strategy; the merge fallback must not override an explicit choice like --ff-only.
const RECONCILIATION_PULL_ARG_PATTERN =
  /^(--rebase|--no-rebase|--ff-only|--ff|--no-ff|--merge|-r)(=|$)/
// Why: --no-rebase (historical merge default) predates the 2.25 baseline, so this fallback is safe on every supported Git.
export const MERGE_RECONCILIATION_PULL_ARGS = ['--no-rebase']

function originalIndexAfterRemovals(
  redactedIndex: number,
  removed: readonly { start: number; end: number }[]
): number {
  let original = redactedIndex
  for (const span of removed) {
    if (span.start > original) {
      break
    }
    original += span.end - span.start
  }
  return original
}

export function findUrlCredentialSpans(message: string): { start: number; end: number }[] {
  const passwordSpans: { start: number; end: number }[] = []
  // Search fixed delimiters first so long scheme-like words cannot cause quadratic retries.
  for (
    let separator = message.indexOf('://');
    separator !== -1;
    separator = message.indexOf('://', separator + 3)
  ) {
    if (!hasUrlSchemeBefore(message, separator)) {
      continue
    }
    const authorityStart = separator + 3
    URL_USERPASS_PATTERN.lastIndex = authorityStart
    const credentials = URL_USERPASS_PATTERN.exec(message)
    if (credentials) {
      passwordSpans.push({ start: authorityStart, end: authorityStart + credentials[0].length })
    }
  }
  const withoutPasswords = stripSpans(message, passwordSpans)
  const tokenSpans: { start: number; end: number }[] = []
  for (const match of withoutPasswords.matchAll(HTTPS_TOKEN_URL_PATTERN)) {
    const scheme = match[1] ?? ''
    // Why: token matches are on the password-stripped string; later tokens must not treat earlier tokens as removed.
    const start = originalIndexAfterRemovals(match.index + scheme.length, passwordSpans)
    const end = originalIndexAfterRemovals(match.index + match[0].length, passwordSpans)
    tokenSpans.push({ start, end })
  }
  return [...passwordSpans, ...tokenSpans]
}

function stripSpans(message: string, spans: readonly { start: number; end: number }[]): string {
  if (spans.length === 0) {
    return message
  }
  let retainedStart = 0
  let stripped = ''
  for (const span of spans) {
    stripped += message.slice(retainedStart, span.start)
    retainedStart = span.end
  }
  return stripped + message.slice(retainedStart)
}

export function stripCredentialsFromMessage(message: string): string {
  const spans: string[] = []
  let retainedStart = 0
  // Search fixed delimiters first so long scheme-like words cannot cause quadratic retries.
  for (
    let separator = message.indexOf('://');
    separator !== -1;
    separator = message.indexOf('://', separator + 3)
  ) {
    if (!hasUrlSchemeBefore(message, separator)) {
      continue
    }
    const authorityStart = separator + 3
    URL_USERPASS_PATTERN.lastIndex = authorityStart
    const credentials = URL_USERPASS_PATTERN.exec(message)
    if (credentials) {
      spans.push(message.slice(retainedStart, authorityStart))
      retainedStart = authorityStart + credentials[0].length
    }
  }
  const withoutPasswords =
    retainedStart === 0 ? message : spans.join('') + message.slice(retainedStart)
  return withoutPasswords.replace(HTTPS_TOKEN_URL_PATTERN, '$1')
}

function hasUrlSchemeBefore(message: string, separator: number): boolean {
  for (let index = separator - 1; index >= 0; index--) {
    const code = message.charCodeAt(index)
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      return true
    }
    if ((code < 48 || code > 57) && code !== 43 && code !== 45 && code !== 46) {
      return false
    }
  }
  return false
}

export type SubmodulePushFailure = {
  submoduleName: string | null
  remoteChanged: boolean
  detail: string
}

// Why: the renderer rebuilds this classification as translated copy; detail stays English for main/CLI.
export function classifySubmodulePushFailure(message: string): SubmodulePushFailure | null {
  const raw = stripCredentialsFromMessage(stripAnsiEscapeSequences(message))
  const trimmed = raw.trim()
  const normalizedMatch = trimmed.match(NORMALIZED_SUBMODULE_PUSH_FAILURE_PATTERN)
  if (normalizedMatch) {
    return {
      submoduleName: normalizedMatch[2] ?? null,
      remoteChanged: normalizedMatch[3] !== undefined,
      detail: normalizedMatch[1]
    }
  }
  if (!SUBMODULE_PUSH_FAILURE_SENTINEL_PATTERN.test(trimmed)) {
    return null
  }

  // Why: recursive push hides the actionable nested rejection behind a top-level "failed to push all needed submodules" line.
  const submoduleName = trimmed.match(SUBMODULE_PUSH_FAILURE_PATTERN)?.[1]?.trim() || null
  const remoteChanged = SUBMODULE_REMOTE_CHANGED_PATTERN.test(trimmed)
  return {
    submoduleName,
    remoteChanged,
    detail: formatSubmodulePushFailureSentence(submoduleName, remoteChanged)
  }
}

export function formatSubmodulePushFailureSentence(
  submoduleName: string | null,
  remoteChanged: boolean
): string {
  const subject = submoduleName ? `Submodule '${submoduleName}'` : 'A submodule'
  return remoteChanged
    ? `${subject} has remote changes. Pull inside the submodule, then try again.`
    : `${subject} could not be pushed. Resolve the submodule push error, then try again.`
}

export function formatSubmodulePushFailureDetail(message: string): string | null {
  return classifySubmodulePushFailure(message)?.detail ?? null
}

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
export const REMOTE_READ_FAILURE_LINE = 'fatal: Could not read from remote repository.'
export const REMOTE_READ_FAILURE_CAUSE_PATTERN =
  /^(?:ERROR:|FATAL:|Received disconnect|(?:\S+: )?Permission denied|Host key verification failed)/
const REMOTE_READ_FAILURE_NOISE_LINE_PATTERN =
  /^(?:(?:remote:)?[\s=]*|Warning: Permanently added .*|\*\* .*|Cloning into .*|warning: .*|error:)$/
// Why: bound work and output against hostile multi-MB stderr.
const DIAGNOSTIC_STDERR_TAIL_MAX_CHARS = 64 * 1024
const DIAGNOSTIC_LINE_MAX_CHARS = 500

function extractDiagnosticLine(message: string): string {
  // Why: one line only; the full blob risks leaking local paths/env to the UI.
  const stderr = stderrTail(message)
  return boundDiagnosticLine(findDiagnosticLine(stderr) ?? lastNonEmptyLine(stderr) ?? '')
}

function boundDiagnosticLine(diagnostic: string): string {
  const line = diagnostic.replace(WRAPPED_CLAUSE_TAIL_PATTERN, '').trimEnd()
  return line.length > DIAGNOSTIC_LINE_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(line, DIAGNOSTIC_LINE_MAX_CHARS).trimEnd()}...`
    : line
}

// Git's rebase stop lines (merge and apply backends); rebase=merges can print one without `error:`.
export const REBASE_STOP_LINE_PATTERN =
  /^(?:error: )?(?:could not apply|Failed to merge in the changes).*/im

// Why: Git prints merge conflicts on stdout, which error.message (stderr) never carries.
function extractPullConflict(error: Error, stderr: string): string | null {
  const stdout = 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : ''
  const conflict = /^CONFLICT \(.*/m.exec(stdout)?.[0]
  if (!conflict) {
    return null
  }
  const line = boundDiagnosticLine(stripCredentialsFromMessage(stripAnsiEscapeSequences(conflict)))
  // Why: a merge driver's own error can precede the stop line that marks a rebase.
  const tail = stderrTail(stderr)
  const stopLine = REBASE_STOP_LINE_PATTERN.exec(tail)?.[0] ?? findDiagnosticLine(tail)
  return stopLine ? `${line}\n${boundDiagnosticLine(stopLine)}` : line
}

// Why: over HTTPS Git's closing fatal: line gives only a status; the server's refusal is on remote: lines.
const SERVER_MESSAGE_LINE_PATTERN = /^remote:[ \t=]*[^\s=].*/m

/** The one line of a failed fetch's output that says why, in Git's or the server's own words. */
export function gitFetchFailureReason(message: string): string {
  const output = stderrTail(stripCredentialsFromMessage(stripAnsiEscapeSequences(message)))
  return boundDiagnosticLine(
    output.match(SERVER_MESSAGE_LINE_PATTERN)?.[0] ??
      findDiagnosticLine(output) ??
      output.split('\n', 1)[0]
  )
}

// Why: a window that starts mid-line would offer a fragment as the cause.
function stderrTail(message: string): string {
  if (message.length <= DIAGNOSTIC_STDERR_TAIL_MAX_CHARS) {
    return message
  }
  const tail = sliceTailAtCodeUnitLimit(message, DIAGNOSTIC_STDERR_TAIL_MAX_CHARS)
  return tail.slice(tail.indexOf('\n') + 1)
}

function findDiagnosticLine(stderr: string): string | null {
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

export function findRemoteReadFailureCause(stderrBefore: string): string | null {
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

// Why: Git 2.27+ refuses divergent pulls when no pull.rebase/pull.ff policy is set; detected so callers can retry as merge.
export function isDivergentPullReconciliationError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  return DIVERGENT_PULL_RECONCILIATION_PATTERN.test(stripCredentialsFromMessage(error.message))
}

// Why: if the pull already specifies a reconcile strategy, the caller's choice must win over the merge fallback.
export function pullArgsSpecifyReconciliation(pullArgs: string[]): boolean {
  return pullArgs.some((arg) => RECONCILIATION_PULL_ARG_PATTERN.test(arg))
}

// Git 2.27+ divergent-pull refusal without repo policy can retry historical merge behavior.
// This depends on repo config/branch state, not a stable host capability.
export async function runPullWithDivergenceFallback<T>(
  pullArgs: string[],
  runPull: (effectiveArgs: string[]) => Promise<T>
): Promise<T> {
  try {
    return await runPull(pullArgs)
  } catch (error) {
    if (!pullArgsSpecifyReconciliation(pullArgs) && isDivergentPullReconciliationError(error)) {
      return runPull([...MERGE_RECONCILIATION_PULL_ARGS, ...pullArgs])
    }
    throw error
  }
}

// Exec timeouts kill via SIGTERM without Git stderr, so message text cannot distinguish them from Git failures.
export function isExecKilledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const { killed, signal } = error as { killed?: unknown; signal?: unknown }
  return killed === true || (typeof signal === 'string' && signal.length > 0)
}

export type GitRemoteOperation = 'push' | 'pull' | 'fetch' | 'upstream'

// Why: Git's closing push summary; it names the remote, not the cause.
export const PUSH_TRACKING_FAILURE_PREFIX = 'Pushed successfully, but could not set upstream.'

export const PUSH_SUMMARY_ERROR_LINE_PREFIX = 'error: failed to push some refs'

export const GIT_AUTHENTICATION_FAILED_MESSAGE =
  'Authentication failed. Check your remote credentials.'

export const GIT_NETWORK_ERROR_MESSAGE = 'Network error. Check your connection.'

export const GIT_NO_UPSTREAM_MESSAGE = 'Branch has no upstream. Publish the branch first.'

export function normalizeGitErrorMessage(error: unknown, operation?: GitRemoteOperation): string {
  if (!(error instanceof Error)) {
    return 'Git remote operation failed.'
  }

  // Why: scrub credentials up-front so every downstream branch operates on already-redacted text.
  const raw = stripCredentialsFromMessage(stripAnsiEscapeSequences(error.message))

  const submodulePushFailureDetail = formatSubmodulePushFailureDetail(raw)
  if ((operation === 'push' || operation === undefined) && submodulePushFailureDetail) {
    return submodulePushFailureDetail
  }

  // Why: checked before the rest; a rebase's stderr quotes the commit subject that later checks scan.
  const pullConflict = operation === 'pull' ? extractPullConflict(error, raw) : null
  if (pullConflict) {
    return pullConflict
  }

  // Why: `non-fast-forward`/`fetch first` also occur on fetch/pull, so gate this push-specific guidance to push.
  if (
    (operation === 'push' || operation === undefined) &&
    (raw.includes('non-fast-forward') || raw.includes('fetch first'))
  ) {
    return 'Push rejected: remote has newer commits (non-fast-forward). Please pull or sync first.'
  }

  if (operation === 'push' && (STALE_LEASE_REJECTION_PATTERN.test(raw) || isPushHookFailure(raw))) {
    // Lease rejection and pre-push hook details precede Git's generic "failed to push some refs" tail line.
    return raw.trim()
  }

  if (
    raw.includes('could not read Username') ||
    raw.includes('could not read Password') ||
    raw.includes('Authentication failed') ||
    raw.includes('fatal: unable to get password from user')
  ) {
    return GIT_AUTHENTICATION_FAILED_MESSAGE
  }

  if (raw.includes('Could not resolve host') || raw.includes('Network is unreachable')) {
    return GIT_NETWORK_ERROR_MESSAGE
  }

  if (raw.includes('no tracking information') || raw.includes('no upstream')) {
    return GIT_NO_UPSTREAM_MESSAGE
  }

  if (operation === 'pull' && DIVERGENT_PULL_RECONCILIATION_PATTERN.test(raw)) {
    return (
      'Pull needs a Git pull policy for divergent branches. Configure one for this repository ' +
      'or host, then try again: git config pull.rebase false (merge), ' +
      'git config pull.rebase true (rebase), or git config pull.ff only (fast-forward only).'
    )
  }

  if (
    raw.includes('Your local changes to the following files would be overwritten') ||
    raw.includes('Your local changes would be overwritten')
  ) {
    return 'Pull would overwrite local changes. Commit, stash, or discard them before pulling.'
  }

  if (raw.includes('untracked working tree files would be overwritten')) {
    return 'Pull would overwrite untracked files. Move, remove, or add them before pulling.'
  }

  const diagnostic = extractDiagnosticLine(raw)
  // Why: Git's closing summary names the remote, not why the server refused the ref.
  const rejection =
    operation === 'push' && diagnostic.startsWith(PUSH_SUMMARY_ERROR_LINE_PREFIX)
      ? findRemoteRejection(stderrTail(raw))
      : null
  if (!rejection) {
    return diagnostic
  }
  const reason = extractDiagnosticLine(rejection.reason)
  const refStatus = extractDiagnosticLine(rejection.refStatus)
  // Why: the ref status keeps a server refusal out of local push-hook classification downstream.
  return reason === refStatus ? reason : `${reason}\n${refStatus}`
}

// Why: require a `fatal:` prefix so wrapped command text or hook/progress output can't spuriously match and mask real failures.
const NO_UPSTREAM_PHRASE_PATTERN =
  /no upstream configured|no tracking information|HEAD does not point|Needed a single revision|ambiguous argument 'HEAD@\{u\}'/i
const FATAL_PREFIX_PATTERN = /(^|\n)fatal:/i

export function isNoUpstreamError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const message = error.message
  return FATAL_PREFIX_PATTERN.test(message) && NO_UPSTREAM_PHRASE_PATTERN.test(message)
}

/** The branch has an upstream, but no fetch rule of this clone covers it. */
export function isUnmappedUpstreamError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /(^|\n)fatal: upstream branch .* not stored as a remote-tracking branch/i.test(error.message)
  )
}
