import { isFinalAutomationRunStatus, type AutomationRun } from './automation-run'

export const MAX_AUTOMATION_RUNS_PER_AUTOMATION = 100

function isNewerOrEqualRun(a: AutomationRun, b: AutomationRun): boolean {
  return a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.scheduledFor >= b.scheduledFor
}

// Bound runs because every save serializes the whole blob (28.5MB once blocked flush for 210ms).
export function pruneAutomationRuns(
  runs: readonly AutomationRun[],
  maxPerAutomation: number = MAX_AUTOMATION_RUNS_PER_AUTOMATION
): AutomationRun[] {
  const evictionCounts = new Map<string, number>()
  const limit = Math.max(0, maxPerAutomation)
  for (const automationRuns of Map.groupBy(runs, (run) => run.automationId).values()) {
    // Appending a run typically puts just one automation above its cap.
    if (automationRuns.length <= limit) {
      continue
    }
    // Exempt active runs and only the newest run per retained terminalPtyId so reused PTYs stay bounded.
    const newestByPty = new Map<string, AutomationRun>()
    for (const run of automationRuns) {
      if (!run.terminalPtyId) {
        continue
      }
      const prev = newestByPty.get(run.terminalPtyId)
      if (!prev || isNewerOrEqualRun(run, prev)) {
        newestByPty.set(run.terminalPtyId, run)
      }
    }
    const protectedIds = new Set<string>()
    for (const run of automationRuns) {
      if (!isFinalAutomationRunStatus(run.status)) {
        protectedIds.add(run.id)
      }
    }
    for (const run of newestByPty.values()) {
      protectedIds.add(run.id)
    }
    const remaining = Math.max(0, limit - protectedIds.size)
    const evictable = automationRuns.filter((run) => !protectedIds.has(run.id))
    // Order by append createdAt then scheduledFor for stable same-millisecond eviction.
    if (remaining > 0 && evictable.length > remaining) {
      evictable.sort((a, b) => b.createdAt - a.createdAt || b.scheduledFor - a.scheduledFor)
    }
    for (const run of evictable.slice(remaining)) {
      evictionCounts.set(run.id, (evictionCounts.get(run.id) ?? 0) + 1)
    }
  }

  if (!evictionCounts.size) {
    return runs.slice()
  }
  // Legacy histories can repeat IDs, even across automations. Only drop an ID
  // when every occurrence is in an evicted tail, including ties and repeated rows.
  for (const run of runs) {
    const count = evictionCounts.get(run.id)
    if (count !== undefined) {
      evictionCounts.set(run.id, count - 1)
    }
  }

  // Survivors keep their original append order — callers index by position.
  return runs.filter((run) => evictionCounts.get(run.id) !== 0)
}

/** Number legacy runs before pruning. Continue above retained maximums, never append positions: pre-runNumber downgrades can append blanks after pruned 101+ survivors and would reissue titles. */
export function backfillAutomationRunNumbers(runs: readonly AutomationRun[]): AutomationRun[] {
  const highestPerAutomation = new Map<string, number>()
  for (const run of runs) {
    if (run.runNumber !== undefined) {
      const highest = highestPerAutomation.get(run.automationId) ?? 0
      highestPerAutomation.set(run.automationId, Math.max(highest, run.runNumber))
    }
  }
  return runs.map((run) => {
    if (run.runNumber !== undefined) {
      return run
    }
    const runNumber = (highestPerAutomation.get(run.automationId) ?? 0) + 1
    highestPerAutomation.set(run.automationId, runNumber)
    return { ...run, runNumber }
  })
}

/** Next run number for one automation, given only the runs still retained. */
export function nextAutomationRunNumber(runsForAutomation: readonly AutomationRun[]): number {
  // Why: seed with the count so legacy runs that predate `runNumber` still advance.
  return (
    runsForAutomation.reduce(
      (n, run) => Math.max(n, run.runNumber ?? 0),
      runsForAutomation.length
    ) + 1
  )
}
