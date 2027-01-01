import type { AutomationRun, AutomationRunsPage, ReadonlyAutomationRun } from './automation-run'

const MAX_PAGE_SIZE = 100
// 旧版游标是纯数字偏移量；时间戳量级的数字是丢了 ":id" 的 keyset 游标，不当偏移量接受。
const MAX_LEGACY_OFFSET = 1_000_000_000
const DIGITS_ONLY = /^\d+$/

/** Read keyset createdAt:id boundaries and legacy offsets so pre-upgrade cursors remain usable. */
export type AutomationRunCursor =
  | { kind: 'key'; createdAt: number; id: string }
  | { kind: 'offset'; offset: number }

/** 严格解析游标：`createdAt:id` 或旧版正偏移量，其余一律返回 null。 */
export function parseAutomationRunCursor(cursor: string): AutomationRunCursor | null {
  const separator = cursor.indexOf(':')
  if (separator === -1) {
    if (!DIGITS_ONLY.test(cursor)) {
      return null
    }
    const offset = Number(cursor)
    return Number.isSafeInteger(offset) && offset > 0 && offset <= MAX_LEGACY_OFFSET
      ? { kind: 'offset', offset }
      : null
  }
  const createdAtText = cursor.slice(0, separator)
  const id = cursor.slice(separator + 1)
  if (!DIGITS_ONLY.test(createdAtText) || !id) {
    return null
  }
  const createdAt = Number(createdAtText)
  return Number.isSafeInteger(createdAt) ? { kind: 'key', createdAt, id } : null
}

function decodeAutomationRunCursor(cursor: string | undefined): AutomationRunCursor | null {
  return cursor ? parseAutomationRunCursor(cursor) : null
}

/** The keyset cursor that resumes after `run`. */
export function automationRunCursor(run: Pick<AutomationRun, 'createdAt' | 'id'>): string {
  return `${run.createdAt}:${run.id}`
}

/** Order by createdAt then id so pruning a boundary cannot hide tied runs. */
export function compareAutomationRunsNewestFirst(
  left: Pick<AutomationRun, 'createdAt' | 'id'>,
  right: Pick<AutomationRun, 'createdAt' | 'id'>
): number {
  return right.createdAt - left.createdAt || left.id.localeCompare(right.id)
}

function pageStartIndex(
  runs: readonly ReadonlyAutomationRun[],
  cursor: AutomationRunCursor | null
): number {
  if (!cursor) {
    return 0
  }
  if (cursor.kind === 'offset') {
    return Math.min(cursor.offset, runs.length)
  }
  const boundary = runs.findIndex(
    (run) => run.id === cursor.id && run.createdAt === cursor.createdAt
  )
  if (boundary !== -1) {
    return boundary + 1
  }
  // Resume after pruned keyset boundaries without dropping createdAt ties.
  const older = runs.findIndex((run) => compareAutomationRunsNewestFirst(cursor, run) < 0)
  return older === -1 ? runs.length : older
}

/** Require newest-first sorted runs; keyset boundaries prevent inter-page inserts shifting offsets and skipping runs. */
export function paginateAutomationRuns(
  runs: readonly ReadonlyAutomationRun[],
  limit?: number,
  cursor?: string
): AutomationRunsPage {
  const start = pageStartIndex(runs, decodeAutomationRunCursor(cursor))
  const boundedLimit = Math.min(Math.max(1, limit ?? 100), MAX_PAGE_SIZE)
  const page = runs.slice(start, start + boundedLimit)
  const last = page.at(-1)
  return {
    runs: page,
    nextCursor: last && start + page.length < runs.length ? automationRunCursor(last) : null
  }
}
