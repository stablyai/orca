// A bot's last 24 hours: what counts, and when each finished row ended.
import { getToneForAutomationRunStatus } from '../../automation-last-run'
import type { BotSessionActivityRow } from './bot-activity-model'

export const BOT_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000

type BotDailyCounts = { done: number; failed: number }

export type BotDailyTotals = BotDailyCounts & {
  /** The host read only its newest workers, so the counts are a floor. */
  partial?: boolean
  /** Each automation's share, so a client can drop one it just deleted. */
  byAutomation?: Record<string, BotDailyCounts>
}

/** A worker is placed by when it settled; a run or thread only records one time. */
export function botActivityEndedAt(row: BotSessionActivityRow): number {
  return row.kind === 'worker' ? (row.worker?.settledAt ?? row.at) : row.at
}

export function botActivitySkippedRun(row: BotSessionActivityRow): boolean {
  return row.kind === 'run' && getToneForAutomationRunStatus(row.status) === 'skipped'
}

/** The finished rows of the 24 hours before `now`, skipped runs left out. */
export function botDailyRows(
  completed: readonly BotSessionActivityRow[],
  now: number
): BotSessionActivityRow[] {
  return completed.filter((row) => {
    const endedAt = botActivityEndedAt(row)
    return (
      !botActivitySkippedRun(row) &&
      endedAt > 0 &&
      endedAt <= now &&
      endedAt >= now - BOT_DAILY_WINDOW_MS
    )
  })
}

export function botDailyTotals(rows: readonly BotSessionActivityRow[]): BotDailyTotals {
  const totals: BotDailyCounts = { done: 0, failed: 0 }
  const byAutomation: Record<string, BotDailyCounts> = {}
  for (const row of rows) {
    const outcome = row.dot === 'done' ? 'done' : row.dot === 'failed' ? 'failed' : null
    if (!outcome) {
      continue
    }
    totals[outcome] += 1
    if (row.kind === 'run') {
      const counts = (byAutomation[row.automationId] ??= { done: 0, failed: 0 })
      counts[outcome] += 1
    }
  }
  return { ...totals, byAutomation }
}
