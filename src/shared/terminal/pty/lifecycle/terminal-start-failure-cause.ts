import { redactString } from '../../../observability/redactor'
import {
  readableWslDistroHoldText,
  wslDistroHoldMessage,
  wslDistroHoldUserMessage,
  type WslDistroHoldState
} from '../../../remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import {
  CREATE_WARNING_DISTRO,
  boundCreateWarningText,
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
import { TerminalHostCapError, readTerminalHostCapRefusal } from './terminal-host-cap-refusal'
import { formatTerminalStartFailure, readTerminalStartFailure } from './terminal-start-failure'

const UNCERTAIN_START = 'agent_session_operation_unknown'
const STACK_FRAME = /^\s*at\s/
// The wrappers hosts put before a hint on its line: an Error's own name, and the local shell spawn.
const HINT_WRAPPER = /^(?:Error: |Failed to spawn shell "[^"\r\n]*": )$/
// Where the worded host-cap refusal begins; its subject sits before the fixed reason.
const DESCRIBED_CAP_START = 'Orca refused '
const DESCRIBED_CAP = ' because this host is at its terminal limit'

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

// Hints start a line, alone or after a known wrapper, never inside other prose.
function startsAtBoundary(text: string, index: number): boolean {
  const lineStart = index === 0 ? 0 : text.lastIndexOf('\n', index - 1) + 1
  const prefix = text.slice(lineStart, index)
  return prefix === '' || HINT_WRAPPER.test(prefix)
}

function endsAtBoundary(text: string, end: number): boolean {
  return end === text.length || text[end] === '\n' || text[end] === '\r' || text[end] === ' '
}

function indexesOf(text: string, part: string): number[] {
  const found: number[] = []
  for (let index = text.indexOf(part); index !== -1; index = text.indexOf(part, index + 1)) {
    found.push(index)
  }
  return found
}

function hasBoundedHint(text: string, hints: readonly string[]): boolean {
  return hints.some((hint) =>
    indexesOf(text, hint).some(
      (index) => startsAtBoundary(text, index) && endsAtBoundary(text, index + hint.length)
    )
  )
}

/** Every host-cap refusal at a boundary, as the hint or its worded form, each with its own counts. */
function hostCapCauses(text: string): CreateWarningTerminalCause[] {
  const causes: CreateWarningTerminalCause[] = []
  for (const index of indexesOf(text, TERMINAL_HOST_CAP_HINT)) {
    if (startsAtBoundary(text, index)) {
      const refusal = readTerminalHostCapRefusal(text.slice(index))
      causes.push(hostCapCause(refusal?.inUse, refusal?.limit))
    }
  }
  for (const index of indexesOf(text, DESCRIBED_CAP_START)) {
    const lineEnd = text.indexOf('\n', index)
    const line = text.slice(index, lineEnd === -1 ? undefined : lineEnd)
    if (startsAtBoundary(text, index) && line.includes(DESCRIBED_CAP)) {
      const refusal = readTerminalHostCapRefusal(line)
      causes.push(hostCapCause(refusal?.inUse, refusal?.limit))
    }
  }
  return causes
}

function wslHold(distro: string, state: WslDistroHoldState): CreateWarningTerminalCause | null {
  return CREATE_WARNING_DISTRO.test(distro) ? { kind: 'wsl_distro_hold', distro, state } : null
}

/** Every WSL hold at a boundary, as its raw code or its readable sentence; null marks a malformed one. */
function wslHoldCauses(text: string): (CreateWarningTerminalCause | null)[] {
  const causes: (CreateWarningTerminalCause | null)[] = []
  for (const state of ['stopped', 'unverifiable'] as const) {
    const code = wslDistroHoldMessage('', state)
    for (const index of indexesOf(text, code)) {
      if (startsAtBoundary(text, index)) {
        causes.push(wslHold(text.slice(index + code.length).split(/\s/)[0], state))
      }
    }
    // The sentence is built from fixed parts around the distro, so they locate it.
    const [before, after] = wslDistroHoldUserMessage({ distro: '\0', state }).split('\0')
    for (const index of indexesOf(text, before)) {
      const end = text.indexOf(after, index + before.length)
      if (startsAtBoundary(text, index) && end !== -1 && endsAtBoundary(text, end + after.length)) {
        const distro = text.slice(index + before.length, end)
        causes.push(/\s/.test(distro) ? null : wslHold(distro, state))
      }
    }
  }
  return causes
}

function untypedCause(text: string): CreateWarningTerminalCause {
  const matches = [
    ...wslHoldCauses(text),
    ...hostCapCauses(text),
    hasBoundedHint(text, [PTY_ALLOCATION_HINT, LEGACY_PTY_ALLOCATION_HINT])
      ? ({ kind: 'pty_allocation_limit' } as const)
      : undefined,
    hasBoundedHint(text, [TERMINAL_PROCESS_LIMIT_HINT, LEGACY_TERMINAL_PROCESS_LIMIT_HINT])
      ? ({ kind: 'terminal_process_limit' } as const)
      : undefined
  ].filter((cause) => cause !== undefined)
  const distinct = new Set(matches.map((cause) => JSON.stringify(cause)))
  // Two different claims in one untyped message, or a malformed one, is ambiguous; claim neither.
  return distinct.size === 1 && matches[0] ? matches[0] : { kind: 'unknown' }
}

function lastPathSegment(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part !== '') ?? ''
}

// Absolute POSIX, drive-letter and UNC paths: quoted ones may hold spaces, bare ones end at a delimiter.
const QUOTED_PATH = /(["'])(?:\/|[A-Za-z]:[\\/]|\\\\)[^"'\r\n]*\1/g
// Spawn diagnostics list `shell: <path>, cwd: <path>` unquoted, where a path may hold spaces.
const DIAGNOSTIC_PATH = /(\b(?:shell|cwd): )(?:\/|[A-Za-z]:[\\/]|\\\\)[^,)\r\n]*/g
// Windows paths often hold spaces ("Program Files"), so a bare one runs to the next delimiter.
const BARE_PATH = /(^|[\s(=,:])(?:\/[^\s"'(),;]+|(?:[A-Za-z]:[\\/]|\\\\)[^"'(),;\r\n]*)/g

/** Host paths other than the worktree's say who and where the user is; they become "…". */
function withoutHostPaths(text: string): string {
  return text
    .replace(QUOTED_PATH, (_, quote: string) => `${quote}…${quote}`)
    .replace(DIAGNOSTIC_PATH, (_, key: string) => `${key}…`)
    .replace(BARE_PATH, (match: string, lead: string) => {
      // A sentence's closing period is not part of its path.
      const trailing = /[.:]+$/.exec(match)?.[0] ?? ''
      return `${lead}…${trailing}`
    })
}

/**
 * Host English made safe to send and show: no credentials, stack frames, or host paths; the
 * worktree path becomes its folder name. One line of at most three source lines.
 */
export function sanitizeCreateWarningDetail(text: string, worktreePath: string): string {
  let detail = redactString(text)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !STACK_FRAME.test(line))
    .slice(0, 3)
    .map((line) => line.trim())
    .join(' ')
  const root = worktreePath.replace(/[\\/]+$/, '')
  const base = lastPathSegment(root)
  if (base !== '') {
    // Literal split/join: the path may hold regex metacharacters.
    for (const form of new Set([root, root.replaceAll('\\', '/')])) {
      if (form.length >= 2) {
        detail = detail.split(form).join(base)
      }
    }
  }
  detail = withoutHostPaths(detail)
  return detail === UNCERTAIN_START ? '' : boundCreateWarningText(detail)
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
      cause.kind === 'unknown'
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
