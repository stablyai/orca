import { isFinalAutomationRunStatus, type AutomationRun } from './automation-run'

export const MAX_AUTOMATION_RUNS_PER_AUTOMATION = 100
// Why: a polling precheck records a skipped row every tick; a separate cap keeps those from evicting real runs.
export const MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION = 10

function isNewerOrEqualRun(a: AutomationRun, b: AutomationRun): boolean {
  return a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.scheduledFor >= b.scheduledFor
}

// Bound runs because every save serializes the whole blob (28.5MB once blocked flush for 210ms).
export function pruneAutomationRuns(
  runs: readonly AutomationRun[],
  maxPerAutomation: number = MAX_AUTOMATION_RUNS_PER_AUTOMATION
): AutomationRun[] {
  const kept = new Set<string>()
  const limit = Math.max(0, maxPerAutomation)
  const skippedLimit = Math.min(limit, MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION)
  for (const automationRuns of Map.groupBy(runs, (run) => run.automationId).values()) {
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
    for (const id of protectedIds) {
      kept.add(id)
    }
    const keepNewest = (group: AutomationRun[], max: number): void => {
      // Order by append createdAt then scheduledFor for stable same-millisecond eviction.
      if (group.length > max) {
        group.sort((a, b) => b.createdAt - a.createdAt || b.scheduledFor - a.scheduledFor)
      }
      for (const run of group.slice(0, Math.max(0, max))) {
        kept.add(run.id)
      }
    }
    const evictable = automationRuns.filter((run) => !protectedIds.has(run.id))
    keepNewest(
      evictable.filter((run) => run.status !== 'skipped_precheck'),
      limit - protectedIds.size
    )
    // Why: a polling precheck's skipped rows get their own cap so they never evict real runs.
    keepNewest(
      evictable.filter((run) => run.status === 'skipped_precheck'),
      skippedLimit
    )
  }

  // Survivors keep their original append order — callers index by position.
  return runs.filter((run) => kept.has(run.id))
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
