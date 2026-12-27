import type { TerminalAgent } from '../../../agent-status/identity/terminal-agent'

/** Fresh recipient observation, never child-census or destructive-action evidence. */
export type TerminalForegroundObservation = {
  ptyId: string
  ptyIncarnationId: string
  authorityGeneration: string
  observationEpoch: number
  capturedAgeMs: number
} & TerminalForegroundSample

export type TerminalForegroundSample =
  | {
      verdict: 'observed'
      source: 'pty-master' | 'posix-process-table' | 'windows-console'
      foregroundKind: 'shell' | 'non-shell'
      processName: string | null
      verifiedForegroundAgent?: TerminalAgent | null
      verifiedForegroundProcessKey?: string
      tty?: string
      foregroundPgid?: number
    }
  | {
      verdict: 'unverifiable'
      reason: string
      source?: 'pty-master' | 'posix-process-table' | 'windows-console'
      verifiedForegroundAgent?: never
      verifiedForegroundProcessKey?: never
    }

const VERIFIED_PROCESS_KEY_MAX_LENGTH = 256
const VERIFIED_PROCESS_KEY_TOKEN = /^[!-~]+$/

export function verifiedProcessKeyValue(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= VERIFIED_PROCESS_KEY_MAX_LENGTH &&
    VERIFIED_PROCESS_KEY_TOKEN.test(value)
    ? value
    : undefined
}

export function verifiedProcessKeyFor(
  source:
    | {
        verifiedForegroundAgent?: TerminalAgent | null
        verifiedForegroundProcessKey?: string
      }
    | null
    | undefined,
  agent: string | null | undefined
): string | undefined {
  if (
    !source ||
    typeof agent !== 'string' ||
    agent.length === 0 ||
    source.verifiedForegroundAgent !== agent
  ) {
    return undefined
  }
  return verifiedProcessKeyValue(source.verifiedForegroundProcessKey)
}

export function isTerminalForegroundObservation(
  value: unknown
): value is TerminalForegroundObservation {
  if (!value || typeof value !== 'object') {
    return false
  }
  const text = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= 4096
  const integer = (v: unknown): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
  if (
    !('ptyId' in value) ||
    !text(value.ptyId) ||
    !('ptyIncarnationId' in value) ||
    !text(value.ptyIncarnationId) ||
    !('authorityGeneration' in value) ||
    !text(value.authorityGeneration) ||
    !('observationEpoch' in value) ||
    !integer(value.observationEpoch) ||
    !('capturedAgeMs' in value) ||
    !integer(value.capturedAgeMs) ||
    !('verdict' in value)
  ) {
    return false
  }
  const source = 'source' in value ? value.source : undefined
  if (
    source !== undefined &&
    (typeof source !== 'string' ||
      !['pty-master', 'posix-process-table', 'windows-console'].includes(source))
  ) {
    return false
  }
  if (
    'verifiedForegroundProcessKey' in value &&
    (verifiedProcessKeyValue(value.verifiedForegroundProcessKey) === undefined ||
      !('verifiedForegroundAgent' in value) ||
      !text(value.verifiedForegroundAgent))
  ) {
    return false
  }
  if (value.verdict === 'unverifiable') {
    return !('verifiedForegroundProcessKey' in value) && 'reason' in value && text(value.reason)
  }
  return (
    value.verdict === 'observed' &&
    source !== undefined &&
    'foregroundKind' in value &&
    (value.foregroundKind === 'shell' || value.foregroundKind === 'non-shell') &&
    'processName' in value &&
    (value.processName === null || text(value.processName)) &&
    (!('tty' in value) || text(value.tty)) &&
    (!('foregroundPgid' in value) || (integer(value.foregroundPgid) && value.foregroundPgid > 0))
  )
}
