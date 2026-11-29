import { isFinalAutomationRunStatus, type AutomationRun } from './automation-run'

export const MAX_AUTOMATION_RUNS_PER_AUTOMATION = 100
// Why: a polling precheck records a skipped row every tick; a separate cap keeps those from evicting real runs.
export const MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION = 10

// Bound runs because every save serializes the whole blob (28.5MB once blocked flush for 210ms).
export function pruneAutomationRuns(
  runs: readonly AutomationRun[],
  maxPerAutomation: number = MAX_AUTOMATION_RUNS_PER_AUTOMATION
): AutomationRun[] {
  const kept = new Set<string>()
  // Evict only final runs; delayed dispatched completion still needs its row.
  const finalRuns = runs.filter((run) => isFinalAutomationRunStatus(run.status))
  const keepNewest = (group: AutomationRun[], limit: number): void => {
    // Order by append createdAt then scheduledFor for stable same-millisecond eviction.
    if (group.length > limit) {
      group.sort((a, b) => b.createdAt - a.createdAt || b.scheduledFor - a.scheduledFor)
    }
    // Why: clamp — a negative `slice` end drops from the tail instead of keeping nothing.
    for (const run of group.slice(0, Math.max(0, limit))) {
      kept.add(run.id)
    }
  }
  for (const automationRuns of Map.groupBy(finalRuns, (run) => run.automationId).values()) {
    keepNewest(
      automationRuns.filter((run) => run.status !== 'skipped_precheck'),
      maxPerAutomation
    )
    keepNewest(
      automationRuns.filter((run) => run.status === 'skipped_precheck'),
      Math.min(maxPerAutomation, MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION)
    )
  }

  // Survivors keep their original append order — callers index by position.
  return runs.filter((run) => kept.has(run.id) || !isFinalAutomationRunStatus(run.status))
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
