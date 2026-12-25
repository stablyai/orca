import { MAX_TIMER_DELAY_MS } from '../concurrency/timer-delay'

export const AGENT_PROMPT_EFFECT_TIMEOUT_MS = 30_000
export const ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS = 5_000
export const ORCHESTRATION_MAIL_RECONCILIATION_TIMEOUT_MS = 5_000
export const ORCHESTRATION_READINESS_TIMEOUT_MS = 60_000
export const ORCHESTRATION_FEDERATION_ATTACH_GRACE_MS = AGENT_PROMPT_EFFECT_TIMEOUT_MS + 10_000
export const ORCHESTRATION_WORKER_START_CLIENT_GRACE_MS = AGENT_PROMPT_EFFECT_TIMEOUT_MS + 20_000

export function resolveWorkerStartReadinessTimeoutMs(timeoutMs: number | undefined): number {
  return typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : ORCHESTRATION_READINESS_TIMEOUT_MS
}

/** Total attempts (first try plus retries) for a transient agent-call failure. */
export const AGENT_CALL_RETRY_ATTEMPTS = 3
/** Pause between agent-call attempts, so a passing hiccup settles before the next try. */
export const AGENT_CALL_RETRY_DELAY_MS = 500

/** Clamp a configured attempt count: at least one try, and never so many a hang is mistaken for a retry loop. */
export function resolveAgentCallRetryAttempts(override?: number): number {
  return typeof override === 'number' && Number.isFinite(override)
    ? Math.min(10, Math.max(1, Math.floor(override)))
    : AGENT_CALL_RETRY_ATTEMPTS
}

/** Clamp a configured retry pause: none up to half a minute. */
export function resolveAgentCallRetryDelayMs(override?: number): number {
  return typeof override === 'number' && Number.isFinite(override)
    ? Math.min(30_000, Math.max(0, Math.floor(override)))
    : AGENT_CALL_RETRY_DELAY_MS
}

export function resolveFederationAttachTimeoutMs(
  readinessTimeoutMs = ORCHESTRATION_READINESS_TIMEOUT_MS
): number {
  return readinessTimeoutMs + ORCHESTRATION_FEDERATION_ATTACH_GRACE_MS
}

export function resolveWorkerStartClientTimeoutMs(
  readinessTimeoutMs = ORCHESTRATION_READINESS_TIMEOUT_MS
): number {
  return readinessTimeoutMs + ORCHESTRATION_WORKER_START_CLIENT_GRACE_MS
}

export function isWorkerStartTimeoutWithinTimerLimit(timeoutMs: number | undefined): boolean {
  const readinessTimeoutMs = resolveWorkerStartReadinessTimeoutMs(timeoutMs)
  return (
    Number.isSafeInteger(readinessTimeoutMs) &&
    resolveWorkerStartClientTimeoutMs(readinessTimeoutMs) <= MAX_TIMER_DELAY_MS
  )
}

export function resolveFederationAttachDeadlineMs(args: {
  readinessTimeoutMs?: number
  outerDeadlineMs: number
  nowMs?: number
}): number {
  const nowMs = args.nowMs ?? Date.now()
  return Math.max(
    1,
    Math.min(
      resolveFederationAttachTimeoutMs(args.readinessTimeoutMs),
      args.outerDeadlineMs - nowMs
    )
  )
}
