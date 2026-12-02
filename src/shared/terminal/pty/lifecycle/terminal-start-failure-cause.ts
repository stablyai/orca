import { redactString } from '../../../observability/redactor'
import {
  findWslDistroHoldInText,
  readableWslDistroHoldText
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
  TERMINAL_PROCESS_LIMIT_HINT
} from './terminal-spawn-error-copy'
import { TerminalHostCapError, readTerminalHostCapRefusal } from './terminal-host-cap-refusal'
import { formatTerminalStartFailure, readTerminalStartFailure } from './terminal-start-failure'

const UNCERTAIN_START = 'agent_session_operation_unknown'
const STACK_FRAME = /^\s*at\s/

export type TerminalStartFailureClassification = {
  cause: CreateWarningTerminalCause
  unconfirmed: boolean
  /** Sanitized, bounded host English for disclosure. */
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

// Hints are prepended to the spawn error, and spawn wrappers embed that after ": ".
function startsAtBoundary(text: string, index: number): boolean {
  return index === 0 || text[index - 1] === '\n' || text.slice(index - 2, index) === ': '
}

function endsAtBoundary(text: string, end: number): boolean {
  return end === text.length || text[end] === '\n' || text[end] === ' '
}

function hasBoundedHint(text: string, hints: readonly string[]): boolean {
  return hints.some((hint) => {
    for (let index = text.indexOf(hint); index !== -1; index = text.indexOf(hint, index + 1)) {
      if (startsAtBoundary(text, index) && endsAtBoundary(text, index + hint.length)) {
        return true
      }
    }
    return false
  })
}

function wslHoldCause(text: string): CreateWarningTerminalCause | null {
  const found = findWslDistroHoldInText(text)
  if (!found || !CREATE_WARNING_DISTRO.test(found.hold.distro)) {
    return null
  }
  // The raw code counts only where a host put it, not as a fragment of other text.
  if (found.form === 'code' && !startsAtBoundary(text, text.indexOf(found.matched))) {
    return null
  }
  return { kind: 'wsl_distro_hold', distro: found.hold.distro, state: found.hold.state }
}

function untypedCause(text: string): CreateWarningTerminalCause {
  const hostCap = readTerminalHostCapRefusal(text)
  const matches = [
    wslHoldCause(text),
    hostCap ? hostCapCause(hostCap.inUse, hostCap.limit) : null,
    hasBoundedHint(text, [PTY_ALLOCATION_HINT, LEGACY_PTY_ALLOCATION_HINT])
      ? ({ kind: 'pty_allocation_limit' } as const)
      : null,
    hasBoundedHint(text, [TERMINAL_PROCESS_LIMIT_HINT, LEGACY_TERMINAL_PROCESS_LIMIT_HINT])
      ? ({ kind: 'terminal_process_limit' } as const)
      : null
  ].filter((cause) => cause !== null)
  // Two categories in one untyped message is ambiguous; claim neither.
  return matches.length === 1 ? matches[0] : { kind: 'unknown' }
}

function lastPathSegment(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part !== '') ?? ''
}

/** Host English made safe to send and show: no credentials, stack frames, or full worktree path. */
export function sanitizeCreateWarningDetail(text: string, worktreePath: string): string {
  let detail = redactString(text)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !STACK_FRAME.test(line))
    .slice(0, 3)
    .map((line) => line.trim())
    .join(' ')
  const base = lastPathSegment(worktreePath)
  if (base !== '') {
    // Literal split/join: the path may hold regex metacharacters.
    for (const form of new Set([worktreePath, worktreePath.replaceAll('\\', '/')])) {
      if (form.length >= 2) {
        detail = detail.split(form).join(base)
      }
    }
  }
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
    detail: sanitizeCreateWarningDetail(legacyMessage, context.worktreePath),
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
