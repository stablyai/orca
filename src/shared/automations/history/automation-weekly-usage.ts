import type { AutomationRun } from './automation-run'
import { pruneAutomationRuns } from './automation-run-retention'

const DAY = 24 * 60 * 60 * 1000
const dayStart = (time: number) => Math.floor(time / DAY) * DAY
const weekStart = (now: number) => dayStart(now) - 6 * DAY

type Counts = {
  runs: number
  modelStarts: number
  unknownModelStarts: number
  totalTokens: number
  unknownTokenRuns: number
}

export type AutomationWeeklyUsage = Counts & {
  windowStart: number
  windowEnd: number
  historyIncomplete: boolean
}

type Day = Counts & { start: number; lastRunNumber: number }

export type AutomationRunArchive = {
  automationId: string
  /** Preserve the sequence boundary after an old day's counts expire. */
  lastRunNumberBeforeWindow: number
  days: Day[]
}

function emptyCounts(): Counts {
  return { runs: 0, modelStarts: 0, unknownModelStarts: 0, totalTokens: 0, unknownTokenRuns: 0 }
}

function countRun(counts: Counts, run: AutomationRun): void {
  counts.runs++
  if (run.status?.startsWith('skipped_') || run.notStarted || run.handledInTurn) {
    return
  }
  const usage = run.usage?.status === 'known' ? run.usage : null
  if (usage?.totalTokens == null) {
    counts.unknownTokenRuns++
  } else {
    counts.totalTokens += usage.totalTokens
  }
  // A session can open even if the prompt never reaches the model.
  if (
    usage &&
    [
      usage.totalTokens,
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens,
      usage.cacheWriteTokens,
      usage.reasoningOutputTokens
    ].some((value) => (value ?? 0) > 0)
  ) {
    counts.modelStarts++
  } else {
    counts.unknownModelStarts++
  }
}

function groupWeekByDay(
  runs: readonly AutomationRun[],
  archive: AutomationRunArchive | undefined,
  windowStart: number
): Pick<AutomationRunArchive, 'days' | 'lastRunNumberBeforeWindow'> {
  const windowEnd = windowStart + 7 * DAY
  let lastRunNumberBeforeWindow = archive?.lastRunNumberBeforeWindow ?? 0
  const days = new Map<number, Day>()
  for (const day of archive?.days ?? []) {
    if (day.start < windowStart) {
      lastRunNumberBeforeWindow = Math.max(lastRunNumberBeforeWindow, day.lastRunNumber)
    } else if (day.start < windowEnd) {
      days.set(day.start, { ...day })
    }
  }
  for (const run of runs) {
    const runNumber = run.runNumber ?? 0
    if (run.createdAt < windowStart) {
      lastRunNumberBeforeWindow = Math.max(lastRunNumberBeforeWindow, runNumber)
    } else if (run.createdAt < windowEnd) {
      const start = dayStart(run.createdAt)
      let day = days.get(start)
      if (!day) {
        day = { start, lastRunNumber: 0, ...emptyCounts() }
        days.set(start, day)
      }
      day.lastRunNumber = Math.max(day.lastRunNumber, runNumber)
      countRun(day, run)
    }
  }
  return { lastRunNumberBeforeWindow, days: [...days.values()] }
}

// Only count evictions. A retained run can still receive its usage after completion.
export function pruneAutomationHistory(
  runs: readonly AutomationRun[],
  archives: AutomationRunArchive[] | undefined,
  now: number
): { automationRuns: AutomationRun[]; automationRunArchives?: AutomationRunArchive[] } {
  const evicted: AutomationRun[] = []
  const automationRuns = pruneAutomationRuns(runs, undefined, (run) => evicted.push(run))
  if (!evicted.length) {
    return { automationRuns, automationRunArchives: archives }
  }
  const byId = new Map(archives?.map((archive) => [archive.automationId, archive]))
  for (const [id, rows] of Map.groupBy(evicted, (run) => run.automationId)) {
    byId.set(id, { automationId: id, ...groupWeekByDay(rows, byId.get(id), weekStart(now)) })
  }
  return { automationRuns, automationRunArchives: [...byId.values()] }
}

export function summarizeAutomationWeek(
  runs: readonly AutomationRun[],
  archive: AutomationRunArchive | undefined,
  now: number
): AutomationWeeklyUsage {
  const windowStart = weekStart(now)
  const windowEnd = windowStart + 7 * DAY
  const { days, lastRunNumberBeforeWindow } = groupWeekByDay(runs, archive, windowStart)
  const counts = emptyCounts()
  let lastRunNumber = 0
  for (const day of days) {
    lastRunNumber = Math.max(lastRunNumber, day.lastRunNumber)
    counts.runs += day.runs
    counts.modelStarts += day.modelStarts
    counts.unknownModelStarts += day.unknownModelStarts
    counts.totalTokens += day.totalTokens
    counts.unknownTokenRuns += day.unknownTokenRuns
  }
  // A gap can remain when an older host discarded rows before it started saving counts.
  const historyIncomplete = lastRunNumber - lastRunNumberBeforeWindow > counts.runs
  return { windowStart, windowEnd, ...counts, historyIncomplete }
}
