import { MAX_TIMER_DELAY_MS } from '../concurrency/timer-delay'

export const AGENT_PROMPT_EFFECT_TIMEOUT_MS = 30_000
export const ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS = 5_000
export const ORCHESTRATION_MAIL_RECONCILIATION_TIMEOUT_MS = 5_000
export const ORCHESTRATION_READINESS_TIMEOUT_MS = 60_000
export const ORCHESTRATION_SETUP_TIMEOUT_MS = 180_000
export const ORCHESTRATION_FEDERATION_ATTACH_GRACE_MS = AGENT_PROMPT_EFFECT_TIMEOUT_MS + 10_000
export const ORCHESTRATION_WORKER_START_CLIENT_GRACE_MS = AGENT_PROMPT_EFFECT_TIMEOUT_MS + 20_000
export const WORKER_START_TIMEOUT_TOO_LARGE_MESSAGE = `--timeout-ms plus the Setup wait (--setup-timeout-ms) is too large for worker-start transport grace; the derived timeout must be <= ${MAX_TIMER_DELAY_MS}ms.`

export type WorkerStartWaitOptions = {
  timeoutMs?: number
  setupTimeoutMs?: number
  worktree?: string
  setup?: string
}

function positiveMs(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export function resolveWorkerStartReadinessTimeoutMs(timeoutMs: number | undefined): number {
  return positiveMs(timeoutMs) ?? ORCHESTRATION_READINESS_TIMEOUT_MS
}

/** Without --setup-timeout-ms, a --timeout-ms past the default still covers Setup, as before the split. */
export function resolveWorkerStartSetupTimeoutMs(
  options: Pick<WorkerStartWaitOptions, 'timeoutMs' | 'setupTimeoutMs'>
): number {
  return (
    positiveMs(options.setupTimeoutMs) ??
    Math.max(ORCHESTRATION_SETUP_TIMEOUT_MS, positiveMs(options.timeoutMs) ?? 0)
  )
}

export function resolveWorkerStartWaitMs(options: WorkerStartWaitOptions): number {
  const runsSetup =
    (options.worktree === 'new-child' || options.worktree === 'new-top-level') &&
    options.setup !== 'skip'
  return (
    resolveWorkerStartReadinessTimeoutMs(options.timeoutMs) +
    (runsSetup ? resolveWorkerStartSetupTimeoutMs(options) : 0)
  )
}

export function resolveFederationAttachTimeoutMs(
  waitMs = ORCHESTRATION_READINESS_TIMEOUT_MS
): number {
  return waitMs + ORCHESTRATION_FEDERATION_ATTACH_GRACE_MS
}

export function resolveWorkerStartClientTimeoutMs(
  waitMs = ORCHESTRATION_READINESS_TIMEOUT_MS
): number {
  return waitMs + ORCHESTRATION_WORKER_START_CLIENT_GRACE_MS
}

export function isWorkerStartTimeoutWithinTimerLimit(options: WorkerStartWaitOptions): boolean {
  const waitMs = resolveWorkerStartWaitMs(options)
  return (
    Number.isSafeInteger(waitMs) && resolveWorkerStartClientTimeoutMs(waitMs) <= MAX_TIMER_DELAY_MS
  )
}

export function resolveFederationAttachDeadlineMs(args: {
  waitMs?: number
  outerDeadlineMs: number
  nowMs?: number
}): number {
  const nowMs = args.nowMs ?? Date.now()
  return Math.max(
    1,
    Math.min(resolveFederationAttachTimeoutMs(args.waitMs), args.outerDeadlineMs - nowMs)
  )
}
