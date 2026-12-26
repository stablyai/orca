/** The longest `worker-start --budget-minutes` a Dispatch can be given: one week. */
export const WORKER_TIME_BUDGET_MAX_MINUTES = 7 * 24 * 60

/** A Dispatch's time budget as worker-show reports it. */
export type WorkerTimeBudget = {
  minutes: number
  /** When the budget runs out, counted from when the start was accepted. */
  deadlineAt: string
  /** The Dispatch was still open past its deadline, or settled after it. */
  overrun: boolean
}

export function isWorkerTimeBudgetMinutes(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= WORKER_TIME_BUDGET_MAX_MINUTES
  )
}

/** The budget a start recorded in its options; undefined when it set none. */
export function readWorkerTimeBudgetMinutes(startOptions: unknown): number | undefined {
  if (!startOptions || typeof startOptions !== 'object' || !('budgetMinutes' in startOptions)) {
    return undefined
  }
  const { budgetMinutes } = startOptions
  return isWorkerTimeBudgetMinutes(budgetMinutes) ? budgetMinutes : undefined
}

/** SQLite's `datetime('now')` is UTC without an offset; null when the text is not one. */
function parseSqliteUtcMs(timestamp: string | null | undefined): number | null {
  if (!timestamp) {
    return null
  }
  const ms = Date.parse(
    /[zZ]|[+-]\d{2}:\d{2}$/.test(timestamp) ? timestamp : `${timestamp.replace(' ', 'T')}Z`
  )
  return Number.isFinite(ms) ? ms : null
}

/** When a Dispatch created at `createdAt` runs out of a budget of `minutes`; null if unreadable. */
export function workerTimeBudgetDeadlineMs(
  createdAt: string | null,
  minutes: number
): number | null {
  const created = parseSqliteUtcMs(createdAt)
  return created === null ? null : created + minutes * 60_000
}

export function projectWorkerTimeBudget(
  dispatch: { created_at: string; completed_at: string | null },
  startOptions: unknown,
  now: number
): WorkerTimeBudget | undefined {
  const minutes = readWorkerTimeBudgetMinutes(startOptions)
  const deadline =
    minutes === undefined ? null : workerTimeBudgetDeadlineMs(dispatch.created_at, minutes)
  if (minutes === undefined || deadline === null) {
    return undefined
  }
  return {
    minutes,
    deadlineAt: new Date(deadline).toISOString(),
    overrun: (parseSqliteUtcMs(dispatch.completed_at) ?? now) > deadline
  }
}
