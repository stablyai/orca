import {
  readableWslDistroHoldText,
  wslDistroHoldMessage,
  wslDistroHoldUserMessage
} from '../../../remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import {
  CREATE_WARNING_DISTRO,
  type CreateWarningItem,
  type CreateWarningTerminal,
  type CreateWarningTerminalCause
} from '../../../worktree/creation/create-warning-details'
import {
  LEGACY_PTY_ALLOCATION_HINT,
  LEGACY_TERMINAL_PROCESS_LIMIT_HINT,
  PTY_ALLOCATION_HINT,
  TERMINAL_HOST_CAP_HINT,
  TERMINAL_PROCESS_LIMIT_HINT
} from './terminal-spawn-error-copy'
import { TERMINAL_HOST_CAP_DESCRIBED, TerminalHostCapError } from './terminal-host-cap-refusal'
import { formatTerminalStartFailure, readTerminalStartFailure } from './terminal-start-failure'
import { sanitizeCreateWarningDetail } from './create-warning-detail-redaction'

const UNCERTAIN_START = 'agent_session_operation_unknown'
// The wrappers hosts put before a hint on its line: an Error's own name, the local shell spawn
// (local-pty-executable-spawn), and the daemon's (formatPtySpawnError). Paths may hold quotes.
const ERROR_PREFIX = 'Error: '
const LOCAL_SHELL_WRAPPER = 'Failed to spawn shell "'
const DAEMON_SHELL_WRAPPER = 'Daemon failed to spawn shell "'
const DAEMON_CWD = '" with cwd "'
const WRAPPER_END = '": '
// The counts TerminalHostCapError and describeTerminalHostCapRefusal put right after a claim.
const HOST_CAP_COUNTS = / \((\d+) of (\d+) terminals in use\)/y
// describeTerminalHostCapRefusal's sentence, read only up to its fixed "Free terminals" advice.
const DESCRIBED_CAP_START = 'Orca refused '
const DESCRIBED_CAP = new RegExp(
  `${DESCRIBED_CAP_START}[^"\`\\r\\n]{1,120}? ${TERMINAL_HOST_CAP_DESCRIBED}(?: \\((\\d+) of (\\d+) terminals in use\\))?\\. Free terminals, then try again`,
  'y'
)
const DISTRO_TOKEN = /\S*/y

export type TerminalStartFailureClassification = {
  cause: CreateWarningTerminalCause
  unconfirmed: boolean
  /** Sanitized, bounded host English for disclosure; '' for a recognized cause. */
  detail: string
  /** The exact text legacy warnings already carry for this failure. */
  legacyMessage: string
}

function hostCapCause(inUse: unknown, limit: unknown): CreateWarningTerminalCause {
  return typeof inUse === 'number' &&
    Number.isSafeInteger(inUse) &&
    inUse >= 0 &&
    typeof limit === 'number' &&
    Number.isSafeInteger(limit) &&
    limit > 0
    ? { kind: 'terminal_host_cap', inUse, limit }
    : { kind: 'terminal_host_cap' }
}

/** Whether a claim's line starts with nothing, or with only a known wrapper, before it. */
function isHintPrefix(prefix: string): boolean {
  const rest = prefix.startsWith(ERROR_PREFIX) ? prefix.slice(ERROR_PREFIX.length) : prefix
  if (rest === '') {
    return true
  }
  if (!rest.endsWith(WRAPPER_END)) {
    return false
  }
  if (rest.startsWith(DAEMON_SHELL_WRAPPER)) {
    const cwd = rest.indexOf(DAEMON_CWD, DAEMON_SHELL_WRAPPER.length)
    return cwd !== -1 && cwd + DAEMON_CWD.length <= rest.length - WRAPPER_END.length
  }
  return (
    rest.startsWith(LOCAL_SHELL_WRAPPER) &&
    rest.length >= LOCAL_SHELL_WRAPPER.length + WRAPPER_END.length
  )
}

function endsAtBoundary(text: string, end: number): boolean {
  return end === text.length || text[end] === '\n' || text[end] === '\r' || text[end] === ' '
}

/** null marks a malformed claim, which makes the whole message ambiguous. */
type Claim = CreateWarningTerminalCause | null

const HINT_CLAIMS: readonly [string, CreateWarningTerminalCause][] = [
  [PTY_ALLOCATION_HINT, { kind: 'pty_allocation_limit' }],
  [LEGACY_PTY_ALLOCATION_HINT, { kind: 'pty_allocation_limit' }],
  [TERMINAL_PROCESS_LIMIT_HINT, { kind: 'terminal_process_limit' }],
  [LEGACY_TERMINAL_PROCESS_LIMIT_HINT, { kind: 'terminal_process_limit' }]
]

const WSL_FORMS = (['stopped', 'unverifiable'] as const).map((state) => {
  // The sentence is built from fixed parts around the distro, so they locate it.
  const [before, after] = wslDistroHoldUserMessage({ distro: '\0', state }).split('\0')
  return { state, code: wslDistroHoldMessage('', state), before, after }
})

function wslHold(distro: string, state: 'stopped' | 'unverifiable'): Claim {
  return CREATE_WARNING_DISTRO.test(distro) ? { kind: 'wsl_distro_hold', distro, state } : null
}

/**
 * The claims on one line, text[start, end): each marker's first occurrence there, and only where
 * the line holds nothing or a known wrapper before it. A multi-line legacy hint starts on its line.
 */
function lineClaims(text: string, start: number, end: number): Claim[] {
  const line = text.slice(start, end)
  const at = (marker: string): number => {
    const index = line.indexOf(marker)
    return index !== -1 && isHintPrefix(line.slice(0, index)) ? start + index : -1
  }
  const claims: Claim[] = []
  for (const [hint, cause] of HINT_CLAIMS) {
    const index = at(hint.split('\n')[0])
    if (index !== -1 && text.startsWith(hint, index) && endsAtBoundary(text, index + hint.length)) {
      claims.push(cause)
    }
  }
  const hinted = at(TERMINAL_HOST_CAP_HINT)
  if (hinted !== -1) {
    HOST_CAP_COUNTS.lastIndex = hinted + TERMINAL_HOST_CAP_HINT.length
    const counts = HOST_CAP_COUNTS.exec(text)
    const claimEnd = counts ? HOST_CAP_COUNTS.lastIndex : hinted + TERMINAL_HOST_CAP_HINT.length
    if (endsAtBoundary(text, claimEnd)) {
      claims.push(
        counts ? hostCapCause(Number(counts[1]), Number(counts[2])) : hostCapCause(null, null)
      )
    }
  }
  const worded = at(DESCRIBED_CAP_START)
  if (worded !== -1) {
    DESCRIBED_CAP.lastIndex = worded
    const sentence = DESCRIBED_CAP.exec(text)
    if (sentence && DESCRIBED_CAP.lastIndex <= end) {
      claims.push(
        sentence[1]
          ? hostCapCause(Number(sentence[1]), Number(sentence[2]))
          : hostCapCause(null, null)
      )
    }
  }
  for (const { state, code, before, after } of WSL_FORMS) {
    const coded = at(code)
    if (coded !== -1) {
      DISTRO_TOKEN.lastIndex = coded + code.length
      claims.push(wslHold(DISTRO_TOKEN.exec(text)?.[0] ?? '', state))
    }
    const told = at(before)
    const afterIndex = told === -1 ? -1 : line.indexOf(after, told - start + before.length)
    if (afterIndex !== -1 && endsAtBoundary(text, start + afterIndex + after.length)) {
      const distro = line.slice(told - start + before.length, afterIndex)
      claims.push(/\s/.test(distro) ? null : wslHold(distro, state))
    }
  }
  return claims
}

/** One linear pass over the lines; two different claims, or a malformed one, claim nothing. */
function untypedCause(text: string): CreateWarningTerminalCause {
  const claims: Claim[] = []
  for (let start = 0; start <= text.length;) {
    const newline = text.indexOf('\n', start)
    const lineEnd = newline === -1 ? text.length : newline
    const end = lineEnd > start && text[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd
    claims.push(...lineClaims(text, start, end))
    if (newline === -1) {
      break
    }
    start = newline + 1
  }
  const distinct = new Set(claims.map((claim) => JSON.stringify(claim)))
  return distinct.size === 1 && claims[0] ? claims[0] : { kind: 'unknown' }
}

/** Why a terminal didn't start, from typed evidence first, then host text at known boundaries. */
export function classifyTerminalStartFailure(
  error: unknown,
  context: { worktreePath: string }
): TerminalStartFailureClassification {
  const message = error instanceof Error ? error.message : String(error)
  const legacyMessage = readableWslDistroHoldText(formatTerminalStartFailure(error) ?? message)
  const cause: CreateWarningTerminalCause =
    error instanceof TerminalHostCapError
      ? hostCapCause(error.inUse, error.limit)
      : readTerminalStartFailure(error)
        ? { kind: 'git_bash_console_capacity' }
        : untypedCause(message)
  return {
    cause,
    unconfirmed: error instanceof Error && error.message === UNCERTAIN_START,
    // A recognized cause is the whole story, and raw host text could carry paths.
    detail:
      cause.kind === 'unknown' && message !== UNCERTAIN_START
        ? sanitizeCreateWarningDetail(legacyMessage, context.worktreePath)
        : '',
    legacyMessage
  }
}

/** The legacy sentence part and typed item for one terminal that failed to start. */
export function terminalStartFailureWarning(
  error: unknown,
  context: { terminal: CreateWarningTerminal; worktreePath: string; agent?: string }
): { legacyMessage: string; item: CreateWarningItem } {
  const classified = classifyTerminalStartFailure(error, context)
  return {
    legacyMessage: classified.legacyMessage,
    item: {
      kind: 'terminal_start_failed',
      terminal: context.terminal,
      cause: classified.cause,
      detail: classified.detail,
      ...(context.terminal === 'startup' && context.agent ? { agent: context.agent } : {}),
      ...(classified.unconfirmed ? { unconfirmed: true as const } : {})
    }
  }
}
